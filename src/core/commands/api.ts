import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, ExitCode } from '../errors.js';
import { type SpecOperationRecord, getSpecOperation } from '../discovery/spec-registry.js';
import { parseJsonObject, parseJsonValue } from './json-args.js';
import { writeJson, writeStatus } from '../output/formatter.js';
import { createProgressTracker } from '../output/progress.js';
import { assertPathAllowed } from '../security/path-guard.js';
import { requireProfileSession, type CommandEnvironment } from '../session.js';
import { type DataCenter } from '../../types/models.js';

export interface ApiCallOptions {
  pathParamsJson?: string | undefined;
  queryJson?: string | undefined;
  headersJson?: string | undefined;
  bodyJson?: string | undefined;
  bodyObject?: unknown;
  bodyFile?: string | undefined;
  out?: string | undefined;
  captureBody?: boolean | undefined;
}

interface ApiCallResultEnvelope {
  operationId: string;
  method: string;
  path: string;
  status: number;
  contentType?: string | undefined;
  body: unknown;
}

export async function readApiOperation(
  env: CommandEnvironment,
  operationId: string,
  options: ApiCallOptions
): Promise<unknown> {
  return apiCallCommand(env, operationId, { ...options, captureBody: true });
}

export async function apiCallCommand(env: CommandEnvironment, operationId: string, options: ApiCallOptions): Promise<unknown> {
  const operation = await getSpecOperation(operationId);
  const session = await requireProfileSession(env);
  validateOperationScopes(session.profile.name, session.profile.scopes, session.tokenSet.scope, operation);

  const userPathParams = options.pathParamsJson ? parseJsonObject(options.pathParamsJson, '--path-params-json') : {};
  const pathParams = { ...userPathParams };

  const resolvedPath = resolveOperationPath(operation, interpolatePath(operation.path, pathParams), session.profile.dc);
  const query = options.queryJson ? parseJsonObject(options.queryJson, '--query-json') : undefined;
  const headers = options.headersJson ? toStringRecord(parseJsonObject(options.headersJson, '--headers-json'), '--headers-json') : undefined;
  const contentType = pickContentType(operation, headers);
  const outputPath = options.out ? path.resolve(options.out) : undefined;
  if (outputPath) {
    await assertPathAllowed(outputPath, 'destination');
  }
  const body = await readBody(operation, options, contentType);

  if (env.options.dryRun) {
    writeStatus(`[dry-run] ${operation.method} ${resolvedPath}`);
    return;
  }

  if (isSpecialUploadOperation(operationId)) {
    await runSpecialUploadOperation(env, operation, session, resolvedPath, options);
    return;
  }

  let response: Response;
  try {
    response = await session.client.callRawApi({
      method: operation.method,
      path: resolvedPath,
      query,
      headers,
      body,
      contentType
    });
  } catch (error) {
    throw withOperationScopeHint(error, operation, session.profile.name);
  }

  const contentTypeHeader = response.headers.get('content-type') ?? undefined;

  if (outputPath) {
    const bytes = Buffer.from(await response.arrayBuffer());
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, bytes);

    writeJson({
      operationId: operation.operationId,
      method: operation.method,
      path: resolvedPath,
      status: response.status,
      contentType: contentTypeHeader,
      out: outputPath,
      bytes: bytes.length
    });
    return;
  }

  const envelope = await buildResponseEnvelope(operation.operationId, operation.method, resolvedPath, response);
  if (options.captureBody) {
    return envelope.body;
  }
  if (env.options.raw) {
    writeRawBody(envelope.body);
    return;
  }

  writeJson(toCompactApiEnvelope(envelope));
}

function isSpecialUploadOperation(operationId: string): boolean {
  return operationId === 'Upload_File' || operationId === 'Upload_New_Version';
}

async function runSpecialUploadOperation(
  env: CommandEnvironment,
  operation: Pick<SpecOperationRecord, 'operationId' | 'method'>,
  session: Awaited<ReturnType<typeof requireProfileSession>>,
  resolvedPath: string,
  options: ApiCallOptions
): Promise<void> {
  const uploadRequest = await readUploadRequest(options);
  await assertPathAllowed(uploadRequest.contentPath, 'source');
  const uploadStats = await fs.stat(uploadRequest.contentPath).catch(() => {
    throw new CliError(`Local file not found: ${uploadRequest.contentPath}`, ExitCode.UsageError);
  });
  if (!uploadStats.isFile()) {
    throw new CliError(`Local path is not a file: ${uploadRequest.contentPath}`, ExitCode.UsageError);
  }

  writeStatus(`Uploading ${path.basename(uploadRequest.contentPath)}...`);
  const progress = createProgressTracker('Upload', uploadStats.size);

  let raw: unknown;
  try {
    raw = operation.operationId === 'Upload_New_Version'
      ? await session.client.uploadVersionRaw(
        uploadRequest.parentId,
        uploadRequest.contentPath,
        uploadRequest.filename,
        uploadRequest.overrideNameExist,
        (uploadedBytes, totalBytes) => {
          progress.update(Math.min(uploadedBytes, totalBytes || uploadStats.size));
        }
      )
      : await session.client.uploadFileRaw(
        uploadRequest.parentId,
        uploadRequest.contentPath,
        uploadRequest.filename,
        (uploadedBytes, totalBytes) => {
          progress.update(Math.min(uploadedBytes, totalBytes || uploadStats.size));
        },
        uploadRequest.overrideNameExist
      );
    progress.stop();
    writeStatus(`Uploaded ${uploadRequest.filename ?? path.basename(uploadRequest.contentPath)}`);
  } catch (error) {
    progress.stop();
    writeStatus('Upload failed');
    throw error;
  }

  const envelope: ApiCallResultEnvelope = {
    operationId: operation.operationId,
    method: operation.method,
    path: resolvedPath,
    status: 200,
    contentType: 'application/vnd.api+json',
    body: raw
  };

  if (env.options.raw) {
    writeRawBody(raw);
    return;
  }

  writeJson(toCompactApiEnvelope(envelope));
}


export function interpolatePath(template: string, pathParams: Record<string, unknown>): string {
  return template.replace(/\{([^}]+)\}/g, (_match, rawName) => {
    const name = String(rawName);
    const value = pathParams[name];
    if (value === undefined || value === null || String(value).trim() === '') {
      throw new CliError(
        `Missing required path parameter '${name}'. Pass it with --path-params-json.`,
        ExitCode.UsageError
      );
    }
    return encodeURIComponent(String(value));
  });
}

function stripApiPrefix(pathname: string): string {
  return pathname.startsWith('/api/v1/') ? pathname.slice('/api/v1'.length) : pathname;
}

export function resolveOperationPath(operation: SpecOperationRecord, relativePath: string, dc: DataCenter): string {
  if (!operation.serverUrl) {
    return stripApiPrefix(relativePath);
  }

  const baseUrl = regionalizeServerUrl(operation.serverUrl, dc);
  return new URL(relativePath.replace(/^\//, ''), `${baseUrl.replace(/\/+$/, '')}/`).toString();
}

function regionalizeServerUrl(serverUrl: string, dc: DataCenter): string {
  const url = new URL(serverUrl);

  if (url.hostname === 'download.zoho.com') {
    url.hostname = downloadHostnameForDc(dc);
    return url.toString();
  }

  if (url.hostname === 'www.zohoapis.com') {
    url.hostname = apiHostnameForDc(dc);
    return url.toString();
  }

  return url.toString();
}

function apiHostnameForDc(dc: DataCenter): string {
  switch (dc) {
    case 'eu':
      return 'www.zohoapis.eu';
    case 'in':
      return 'www.zohoapis.in';
    case 'au':
      return 'www.zohoapis.com.au';
    case 'jp':
      return 'www.zohoapis.jp';
    case 'ca':
      return 'www.zohoapis.ca';
    case 'sa':
      return 'www.zohoapis.sa';
    case 'us':
    default:
      return 'www.zohoapis.com';
  }
}

function downloadHostnameForDc(dc: DataCenter): string {
  switch (dc) {
    case 'eu':
      return 'download.zoho.eu';
    case 'in':
      return 'download.zoho.in';
    case 'au':
      return 'download.zoho.com.au';
    case 'jp':
      return 'download.zoho.jp';
    case 'ca':
      return 'download.zohocloud.ca';
    case 'sa':
      return 'files.zoho.sa';
    case 'us':
    default:
      return 'download.zoho.com';
  }
}

async function readBody(
  operation: Pick<SpecOperationRecord, 'requestContentTypes' | 'requestBodyAttributes' | 'requestBodyPath'>,
  options: ApiCallOptions,
  contentType: string | undefined
): Promise<unknown> {
  if (options.bodyJson && options.bodyFile) {
    throw new CliError('Use either --body-json or --body-file, not both.', ExitCode.UsageError);
  }
  if (options.bodyObject !== undefined && (options.bodyJson || options.bodyFile)) {
    throw new CliError('Use generated body flags or override with --body-json/--body-file, not both.', ExitCode.UsageError);
  }

  if (options.bodyJson) {
    const parsed = parseJsonValue(options.bodyJson, '--body-json');
    return contentType === 'multipart/form-data'
      ? await toMultipartFormData(parsed, operation.requestBodyAttributes)
      : parsed;
  }

  if (options.bodyObject !== undefined) {
    return contentType === 'multipart/form-data'
      ? await toMultipartFormData(extractBodyObjectAtPath(options.bodyObject, operation.requestBodyPath), operation.requestBodyAttributes)
      : options.bodyObject;
  }

  if (!options.bodyFile) {
    return undefined;
  }

  const bodyFilePath = path.resolve(options.bodyFile);
  await assertPathAllowed(bodyFilePath, 'source');
  const contents = await fs.readFile(bodyFilePath, 'utf8');
  try {
    const parsed = JSON.parse(contents);
    return contentType === 'multipart/form-data'
      ? await toMultipartFormData(parsed, operation.requestBodyAttributes)
      : parsed;
  } catch {
    return contents;
  }
}

interface UploadRequest {
  parentId: string;
  contentPath: string;
  filename?: string | undefined;
  overrideNameExist: boolean;
}

async function readUploadRequest(options: ApiCallOptions): Promise<UploadRequest> {
  const request = await readUploadRequestObject(options);
  return {
    parentId: readRequiredUploadString(request.parent_id, 'parent_id'),
    contentPath: readRequiredUploadString(request.content, 'content'),
    filename: readOptionalUploadString(request.filename),
    overrideNameExist: readUploadBoolean(request['override-name-exist'], true)
  };
}

async function readUploadRequestObject(options: ApiCallOptions): Promise<Record<string, unknown>> {
  if (options.bodyObject !== undefined) {
    if (!options.bodyObject || typeof options.bodyObject !== 'object' || Array.isArray(options.bodyObject)) {
      throw new CliError('Upload request body must be a JSON object.', ExitCode.UsageError);
    }
    return options.bodyObject as Record<string, unknown>;
  }

  if (options.bodyJson) {
    return parseJsonObject(options.bodyJson, '--body-json');
  }

  if (options.bodyFile) {
    const bodyFilePath = path.resolve(options.bodyFile);
    await assertPathAllowed(bodyFilePath, 'source');
    const contents = await fs.readFile(bodyFilePath, 'utf8');
    return parseJsonObject(contents, '--body-file');
  }

  throw new CliError('Upload request body is missing. Pass upload fields as command options.', ExitCode.UsageError);
}

function readRequiredUploadString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CliError(`Upload field '${field}' is required.`, ExitCode.UsageError);
  }
  return value.trim();
}

function readOptionalUploadString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function readUploadBoolean(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
    if (['false', '0', 'no', 'n'].includes(normalized)) return false;
  }
  throw new CliError(`Upload field 'override-name-exist' must be a boolean.`, ExitCode.UsageError);
}

function pickContentType(operation: SpecOperationRecord, headers: Record<string, string> | undefined): string | undefined {
  const headerContentType = headers?.['content-type'] ?? headers?.['Content-Type'];
  if (headerContentType) {
    return headerContentType;
  }

  if (operation.requestContentTypes.includes('application/vnd.api+json')) {
    return 'application/vnd.api+json';
  }

  if (operation.requestContentTypes.includes('application/json')) {
    return 'application/json';
  }

  return operation.requestContentTypes[0];
}

function extractBodyObjectAtPath(value: unknown, path: string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

async function toMultipartFormData(
  value: unknown,
  attributes: Pick<SpecOperationRecord, 'requestBodyAttributes'>['requestBodyAttributes']
): Promise<FormData> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliError('Multipart request body must be a JSON object.', ExitCode.UsageError);
  }

  const form = new FormData();
  const attributeByName = new Map(attributes.map((attribute) => [attribute.name, attribute]));

  for (const [name, current] of Object.entries(value as Record<string, unknown>)) {
    if (current === undefined || current === null) {
      continue;
    }

    const attribute = attributeByName.get(name);
    if (attribute?.format === 'binary') {
      if (typeof current !== 'string' || current.trim() === '') {
        throw new CliError(`Multipart field '${name}' expects a local file path.`, ExitCode.UsageError);
      }

      const filePath = path.resolve(current);
      await assertPathAllowed(filePath, 'source');
      const bytes = await fs.readFile(filePath);
      form.append(name, new Blob([bytes]), path.basename(filePath));
      continue;
    }

    form.append(name, typeof current === 'string' ? current : JSON.stringify(current));
  }

  return form;
}

async function buildResponseEnvelope(
  operationId: string,
  method: string,
  resolvedPath: string,
  response: Response
): Promise<ApiCallResultEnvelope> {
  const contentType = response.headers.get('content-type') ?? undefined;
  const body = await parseResponseBody(response, contentType);
  return {
    operationId,
    method,
    path: resolvedPath,
    status: response.status,
    contentType,
    body
  };
}

async function parseResponseBody(response: Response, contentType: string | undefined): Promise<unknown> {
  if (response.status === 204) {
    return null;
  }

  if (!contentType) {
    const text = await response.text();
    return text.trim() === '' ? null : text;
  }

  if (contentType.includes('json')) {
    return await response.json();
  }

  if (contentType.startsWith('text/')) {
    return await response.text();
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    encoding: 'base64',
    bytes: bytes.length,
    data: bytes.toString('base64')
  };
}

function writeRawBody(body: unknown): void {
  if (typeof body === 'string') {
    process.stdout.write(body);
    if (!body.endsWith('\n')) {
      process.stdout.write('\n');
    }
    return;
  }

  writeJson(body);
}

export function toCompactApiEnvelope(envelope: ApiCallResultEnvelope): ApiCallResultEnvelope {
  return {
    ...envelope,
    body: toCompactApiBody(envelope.body)
  };
}

export function toCompactApiBody(body: unknown): unknown {
  if (Array.isArray(body)) {
    return body.map((entry) => toCompactApiBody(entry));
  }

  if (!body || typeof body !== 'object') {
    return body;
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === 'relationships' || key === 'links') {
      continue;
    }

    result[key] = toCompactApiBody(value);
  }

  return result;
}

function toStringRecord(value: Record<string, unknown>, flag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, current] of Object.entries(value)) {
    if (typeof current !== 'string') {
      throw new CliError(`${flag} values must be strings.`, ExitCode.UsageError);
    }
    result[key] = current;
  }
  return result;
}

export function validateOperationScopes(
  profileName: string,
  profileScopes: string[],
  grantedScopeString: string | undefined,
  operation: Pick<SpecOperationRecord, 'operationId' | 'scopes'>
): void {
  if (operation.scopes.length === 0) {
    return;
  }

  const configuredScopes = toScopeSet(profileScopes);
  const missingConfigured = operation.scopes.filter((scope) => !configuredScopes.has(scope.toLowerCase()));
  if (missingConfigured.length > 0) {
    throw new CliError(
      [
        `Operation '${operation.operationId}' requires scopes: ${operation.scopes.join(', ')}.`,
        `Profile '${profileName}' is missing: ${missingConfigured.join(', ')}.`,
        `Run \`workdrive login --profile ${profileName} --add-scopes "${missingConfigured.join(',')}"\` and complete consent again.`
      ].join(' '),
      ExitCode.AuthError
    );
  }

  const grantedScopes = parseGrantedScopes(grantedScopeString);
  if (grantedScopes.size === 0) {
    return;
  }

  const missingGranted = operation.scopes.filter((scope) => !grantedScopes.has(scope.toLowerCase()));
  if (missingGranted.length > 0) {
    throw new CliError(
      [
        `Profile '${profileName}' lists the required scopes for '${operation.operationId}', but the saved OAuth token does not include: ${missingGranted.join(', ')}.`,
        `Run \`workdrive login --profile ${profileName} --add-scopes "${missingGranted.join(',')}"\` and complete consent again.`
      ].join(' '),
      ExitCode.AuthError
    );
  }
}

function parseGrantedScopes(value: string | undefined): Set<string> {
  if (!value || value.trim() === '') {
    return new Set<string>();
  }

  return toScopeSet(
    value
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
  );
}

function toScopeSet(scopes: string[]): Set<string> {
  return new Set(scopes.map((scope) => scope.toLowerCase()));
}

function withOperationScopeHint(
  error: unknown,
  operation: Pick<SpecOperationRecord, 'operationId' | 'scopes'>,
  profileName: string
): unknown {
  if (!(error instanceof CliError)) {
    return error;
  }

  const message = error.message;
  const looksLikeAuthError = message.includes('(401)') || message.includes('(403)');
  if (!looksLikeAuthError || operation.scopes.length === 0) {
    return error;
  }

  return new CliError(
    [
      message,
      `Operation '${operation.operationId}' requires scopes: ${operation.scopes.join(', ')}.`,
      `If the profile should already have them, run \`workdrive login --profile ${profileName}\` again to refresh consent.`
    ].join(' '),
    error.exitCode,
    error.details
  );
}
