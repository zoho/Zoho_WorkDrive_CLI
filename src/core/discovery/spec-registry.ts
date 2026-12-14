import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, ExitCode } from '../errors.js';
import { getSpecsCacheDir } from '../../infra/config/paths.js';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type HttpMethod = typeof HTTP_METHODS[number];

export interface OpenApiParameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required?: boolean | undefined;
  description?: string | undefined;
  schema?: {
    type?: string | undefined;
    enum?: unknown[] | undefined;
    format?: string | undefined;
  } | undefined;
}

interface OpenApiSchema {
  title?: string | undefined;
  type?: string | undefined;
  format?: string | undefined;
  description?: string | undefined;
  enum?: unknown[] | undefined;
  properties?: Record<string, OpenApiSchema> | undefined;
  items?: OpenApiSchema | undefined;
  required?: string[] | undefined;
  oneOf?: OpenApiSchema[] | undefined;
  example?: unknown;
}

export interface RequestBodyAttributeSchema {
  name: string;
  required: boolean;
  type?: string | undefined;
  format?: string | undefined;
  description?: string | undefined;
  example?: string | undefined;
  subPath?: string[] | undefined;
}

export interface RequestBodyShape {
  path: string[];
  attributes: RequestBodyAttributeSchema[];
}

interface OpenApiOperation {
  operationId?: string | undefined;
  summary?: string | undefined;
  description?: string | undefined;
  tags?: string[] | undefined;
  parameters?: OpenApiParameter[] | undefined;
  requestBody?: {
    required?: boolean | undefined;
    content?: Record<string, {
      example?: unknown;
      examples?: Record<string, { value?: unknown; summary?: string }>;
      schema?: OpenApiSchema | undefined;
    }> | undefined;
  } | undefined;
  responses?: Record<string, { description?: string | undefined; content?: Record<string, { schema?: OpenApiSchema | undefined } | undefined> | undefined }> | undefined;
  security?: Array<Record<string, string[]>> | undefined;
  servers?: Array<{ url?: string | undefined }> | undefined;
}

interface OpenApiSpecDocument {
  openapi?: string | undefined;
  info?: {
    title?: string | undefined;
  } | undefined;
  servers?: Array<{ url?: string | undefined }> | undefined;
  paths?: Record<string, Partial<Record<HttpMethod, OpenApiOperation>>> | undefined;
}

export interface SpecOperationRecord {
  operationId: string;
  method: Uppercase<HttpMethod>;
  path: string;
  summary?: string | undefined;
  description?: string | undefined;
  tags: string[];
  parameters: OpenApiParameter[];
  requestBodyRequired: boolean;
  requestContentTypes: string[];
  requestExample?: unknown;
  requestBodyPath: string[];
  requestBodyAttributes: RequestBodyAttributeSchema[];
  requestVariants: Array<{
    title?: string | undefined;
    example?: unknown;
    bodyPath?: string[] | undefined;
    bodyAttributes?: RequestBodyAttributeSchema[] | undefined;
  }>;
  responseStatuses: string[];
  responseContentTypes: string[];
  hasBinaryResponse: boolean;
  scopes: string[];
  serverUrl?: string | undefined;
  sourceFile: string;
}

let cachedRegistry: SpecOperationRecord[] | undefined;

export function clearSpecRegistryCache(): void {
  cachedRegistry = undefined;
}

function isSpecCacheDisabled(): boolean {
  return process.env.WD_CLI_TEST === '1'
    || process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS === '1';
}

function directoryHasSpecJson(candidate: string): boolean {
  try {
    const entries = fs.readdirSync(candidate, { withFileTypes: true });
    return entries.some((entry) => entry.isFile() && entry.name.endsWith('.json'));
  } catch {
    return false;
  }
}

export async function loadSpecRegistry(): Promise<SpecOperationRecord[]> {
  if (cachedRegistry) {
    return cachedRegistry;
  }

  const specDir = await resolveSpecDirectory();
  cachedRegistry = await loadRegistryFromDirectory(specDir);
  return cachedRegistry;
}

export async function getSpecOperation(operationId: string): Promise<SpecOperationRecord> {
  const registry = await loadSpecRegistry();
  const operation = registry.find((entry) => entry.operationId === operationId);
  if (!operation) {
    throw new CliError(
      `Unknown operationId '${operationId}'. Run \`workdrive --help\` to browse the generated command groups.`,
      ExitCode.UsageError
    );
  }
  return operation;
}

export function loadSpecRegistrySync(): SpecOperationRecord[] {
  if (cachedRegistry) {
    return cachedRegistry;
  }

  const specDir = resolveSpecDirectorySync();
  cachedRegistry = loadRegistryFromDirectorySync(specDir);
  return cachedRegistry;
}

async function resolveSpecDirectory(): Promise<string> {
  const candidates = listSpecDirectoryCandidates();

  for (const candidate of candidates) {
    if (await exists(candidate) && directoryHasSpecJson(candidate)) {
      return candidate;
    }
  }

  throw new CliError(
    'Unable to locate local OpenAPI specs. Expected a downloaded cache under the WorkDrive config dir, resources/openapi/workdrive-openapi-json-specs.',
    ExitCode.ApiError
  );
}

function resolveSpecDirectorySync(): string {
  const candidates = listSpecDirectoryCandidates();

  for (const candidate of candidates) {
    if (existsSync(candidate) && directoryHasSpecJson(candidate)) {
      return candidate;
    }
  }

  throw new CliError(
    'Unable to locate local OpenAPI specs. Expected a downloaded cache under the WorkDrive config dir, resources/openapi/workdrive-openapi-json-specs.',
    ExitCode.ApiError
  );
}

function listSpecDirectoryCandidates(): string[] {
  const candidates: string[] = [];

  if (!isSpecCacheDisabled()) {
    candidates.push(getSpecsCacheDir());
  }

  candidates.push(...listBundledSpecDirectoryCandidates());
  return candidates;
}

function listBundledSpecDirectoryCandidates(): string[] {
  const candidates = new Set<string>([
    path.resolve(process.cwd(), 'resources/openapi/workdrive-openapi-json-specs')
  ]);

  const invokedScript = resolveInvokedScriptDir();
  if (invokedScript) {
    candidates.add(path.resolve(invokedScript, '../../resources/openapi/workdrive-openapi-json-specs'));
    candidates.add(path.resolve(invokedScript, '../../specs/workdrive-openapi-json-specs'));
  }

  const moduleDir = resolveCurrentModuleDir();
  if (moduleDir) {
    candidates.add(path.resolve(moduleDir, '../../resources/openapi/workdrive-openapi-json-specs'));
    candidates.add(path.resolve(moduleDir, '../../../resources/openapi/workdrive-openapi-json-specs'));
    candidates.add(path.resolve(moduleDir, '../../specs/workdrive-openapi-json-specs'));
    candidates.add(path.resolve(moduleDir, '../../../specs/workdrive-openapi-json-specs'));
  }

  return [...candidates];
}

function resolveInvokedScriptDir(): string | undefined {
  const invoked = process.argv[1]?.trim();
  if (!invoked) {
    return undefined;
  }

  return path.dirname(path.resolve(invoked));
}

function resolveCurrentModuleDir(): string | undefined {
  if (typeof __dirname === 'string' && __dirname.trim() !== '') {
    return __dirname;
  }

  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}

async function exists(candidate: string): Promise<boolean> {
  try {
    const stat = await fsPromises.stat(candidate);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

function existsSync(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

async function loadRegistryFromDirectory(specDir: string): Promise<SpecOperationRecord[]> {
  const entries = await fsPromises.readdir(specDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  return buildRegistryAsync(specDir, files);
}

function loadRegistryFromDirectorySync(specDir: string): SpecOperationRecord[] {
  const entries = fs.readdirSync(specDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  return buildRegistrySync(specDir, files);
}

async function buildRegistryAsync(specDir: string, files: string[]): Promise<SpecOperationRecord[]> {
  if (files.length === 0) {
    throw new CliError(`No OpenAPI spec JSON files found in ${specDir}.`, ExitCode.ApiError);
  }

  const registry: SpecOperationRecord[] = [];
  const seenIds = new Set<string>();

  for (const file of files) {
    const fullPath = path.join(specDir, file);
    const raw = await fsPromises.readFile(fullPath, 'utf8');
    const spec = JSON.parse(raw) as OpenApiSpecDocument;
    appendOperations(registry, seenIds, spec, file);
  }

  return registry.sort((left, right) => left.operationId.localeCompare(right.operationId));
}

function buildRegistrySync(specDir: string, files: string[]): SpecOperationRecord[] {
  if (files.length === 0) {
    throw new CliError(`No OpenAPI spec JSON files found in ${specDir}.`, ExitCode.ApiError);
  }

  const registry: SpecOperationRecord[] = [];
  const seenIds = new Set<string>();

  for (const file of files) {
    const fullPath = path.join(specDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const spec = JSON.parse(raw) as OpenApiSpecDocument;
    appendOperations(registry, seenIds, spec, file);
  }

  return registry.sort((left, right) => left.operationId.localeCompare(right.operationId));
}

function appendOperations(
  registry: SpecOperationRecord[],
  seenIds: Set<string>,
  spec: OpenApiSpecDocument,
  file: string
): void {
  for (const [apiPath, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem?.[method];
      if (!operation?.operationId) {
        continue;
      }

      if (seenIds.has(operation.operationId)) {
        throw new CliError(`Duplicate OpenAPI operationId detected: ${operation.operationId}`, ExitCode.ApiError);
      }
      seenIds.add(operation.operationId);

      registry.push({
        operationId: operation.operationId,
        method: method.toUpperCase() as Uppercase<HttpMethod>,
        path: apiPath,
        summary: operation.summary,
        description: operation.description,
        tags: operation.tags ?? [],
        parameters: operation.parameters ?? [],
        requestBodyRequired: Boolean(operation.requestBody?.required),
        requestContentTypes: Object.keys(operation.requestBody?.content ?? {}),
        requestExample: findRequestExample(operation),
        requestBodyPath: findRequestBodyShape(operation).path,
        requestBodyAttributes: findRequestBodyShape(operation).attributes,
        requestVariants: findRequestVariants(operation),
        responseStatuses: Object.keys(operation.responses ?? {}),
        responseContentTypes: collectResponseContentTypes(operation),
        hasBinaryResponse: hasBinaryResponse(operation),
        scopes: flattenScopes(operation.security),
        serverUrl: firstServerUrl(operation.servers) ?? firstServerUrl(spec.servers),
        sourceFile: file
      });
    }
  }
}

function flattenScopes(security: Array<Record<string, string[]>> | undefined): string[] {
  if (!security) {
    return [];
  }

  const scopes = new Set<string>();
  for (const requirement of security) {
    for (const values of Object.values(requirement)) {
      for (const value of values) {
        scopes.add(value);
      }
    }
  }

  return [...scopes];
}

function findRequestExample(operation: OpenApiOperation): unknown {
  for (const content of Object.values(operation.requestBody?.content ?? {})) {
    if (content.example !== undefined) {
      return content.example;
    }

    if (content.schema?.example !== undefined) {
      return content.schema.example;
    }

    for (const example of Object.values(content.examples ?? {})) {
      if (example.value !== undefined) {
        return example.value;
      }
    }
  }

  return undefined;
}

function findRequestBodyShape(operation: OpenApiOperation): RequestBodyShape {
  for (const content of Object.values(operation.requestBody?.content ?? {})) {
    const shape = extractRequestBodyShape(content.schema);
    if (shape) {
      return shape;
    }
  }

  return {
    path: [],
    attributes: []
  };
}

function findRequestVariants(
  operation: OpenApiOperation
): Array<{ title?: string | undefined; example?: unknown; bodyPath?: string[] | undefined; bodyAttributes?: RequestBodyAttributeSchema[] | undefined }> {
  const variants: Array<{ title?: string | undefined; example?: unknown; bodyPath?: string[] | undefined; bodyAttributes?: RequestBodyAttributeSchema[] | undefined }> = [];

  for (const content of Object.values(operation.requestBody?.content ?? {})) {
    for (const schemaVariant of content.schema?.oneOf ?? []) {
      const title = extractVariantTitle(schemaVariant);
      const example = schemaVariant.example ?? readNested(schemaVariant, ['properties', 'data', 'example']);
      const shape = extractRequestBodyShape(schemaVariant);
      variants.push({
        title,
        example,
        bodyPath: shape?.path,
        bodyAttributes: shape?.attributes
      });
    }
  }

  return variants;
}

function extractRequestBodyShape(schema: OpenApiSchema | undefined): RequestBodyShape | undefined {
  if (!schema) {
    return undefined;
  }

  const candidates: RequestBodyShape[] = [];
  collectRequestBodyShapeCandidates(schema, [], candidates);
  if (candidates.length === 0) {
    return undefined;
  }

  const attributeShapes = candidates.filter((candidate) => candidate.path[candidate.path.length - 1] === 'attributes');
  const pool = attributeShapes.length > 0 ? attributeShapes : candidates;
  return pool.sort(compareRequestBodyShapes)[0];
}

function collectRequestBodyShapeCandidates(
  schema: OpenApiSchema,
  path: string[],
  candidates: RequestBodyShape[]
): void {
  const properties = schema.properties;
  if (properties) {
    const requiredFields = new Set(schema.required ?? []);
    const writableEntries = Object.entries(properties).filter(([, property]) => isCliWritableLeaf(property) || (path.length > 0 && isJsonLeaf(property)));
    if (writableEntries.length > 0) {
      const nested = Object.entries(properties).flatMap(([parentName, parent]) =>
        isNestedScalarObject(parent)
          ? Object.entries(parent.properties ?? {})
            .filter(([, child]) => isCliWritableLeaf(child))
            .map(([name, child]) => ({
              name,
              required: new Set(parent.required ?? []).has(name),
              type: child.type,
              format: child.format,
              description: child.description,
              subPath: [parentName]
            }))
          : []
      );
      candidates.push({
        path,
        attributes: [
          ...writableEntries.map(([name, property]) => ({
            name,
            required: requiredFields.has(name),
            type: isJsonLeaf(property) ? 'json' : property.type,
            format: property.format,
            description: property.description,
            ...(isJsonLeaf(property) && property.example !== undefined
              ? { example: typeof property.example === 'string' ? property.example : JSON.stringify(property.example) }
              : {})
          })),
          ...nested
        ]
      });
    }

    for (const [name, property] of Object.entries(properties)) {
      if (isTraversableObjectSchema(property)) {
        collectRequestBodyShapeCandidates(property, [...path, name], candidates);
      }
    }
  }

  for (const variant of schema.oneOf ?? []) {
    collectRequestBodyShapeCandidates(variant, path, candidates);
  }
}

function compareRequestBodyShapes(left: RequestBodyShape, right: RequestBodyShape): number {
  const depth = right.path.length - left.path.length;
  if (depth !== 0) {
    return depth;
  }

  const width = right.attributes.length - left.attributes.length;
  if (width !== 0) {
    return width;
  }

  return left.path.join('.').localeCompare(right.path.join('.'));
}

function isTraversableObjectSchema(schema: OpenApiSchema | undefined): boolean {
  if (!schema) {
    return false;
  }

  return Boolean(schema.properties) || schema.type === 'object' || Boolean(schema.oneOf?.length);
}

function isJsonLeaf(schema: OpenApiSchema | undefined): boolean {
  if (!schema) {
    return false;
  }
  return schema.type === 'array' || (schema.type === 'object' && !schema.properties && !schema.oneOf?.length);
}

function isNestedScalarObject(schema: OpenApiSchema | undefined): boolean {
  return Boolean(schema?.properties) && !schema?.oneOf?.length;
}

function isCliWritableLeaf(schema: OpenApiSchema | undefined): boolean {
  if (!schema) {
    return false;
  }

  if (schema.enum && schema.enum.length > 0) {
    return true;
  }

  return ['string', 'number', 'integer', 'boolean'].includes(schema.type ?? '');
}

function readNested(value: unknown, path: string[]): unknown {
  let current: unknown = value;
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function extractVariantTitle(schema: OpenApiSchema): string | undefined {
  if (typeof schema.title === 'string' && schema.title.trim() !== '') {
    return schema.title.trim();
  }

  const dataTitle = schema.properties?.data?.title;
  if (typeof dataTitle === 'string' && dataTitle.trim() !== '') {
    return dataTitle.trim();
  }

  return undefined;
}

function firstServerUrl(servers: Array<{ url?: string | undefined }> | undefined): string | undefined {
  for (const server of servers ?? []) {
    if (typeof server.url === 'string' && server.url.trim() !== '') {
      return server.url.trim();
    }
  }

  return undefined;
}

function collectResponseContentTypes(operation: OpenApiOperation): string[] {
  const values = new Set<string>();
  for (const response of Object.values(operation.responses ?? {})) {
    for (const contentType of Object.keys(response.content ?? {})) {
      if (contentType.trim() !== '') {
        values.add(contentType.trim());
      }
    }
  }

  return [...values];
}

function hasBinaryResponse(operation: OpenApiOperation): boolean {
  const contentTypes = collectResponseContentTypes(operation);
  if (contentTypes.some(isBinaryLikeContentType)) {
    return true;
  }

  for (const response of Object.values(operation.responses ?? {})) {
    for (const content of Object.values(response.content ?? {})) {
      if (containsBinarySchema(content?.schema)) {
        return true;
      }
    }
  }

  const text = `${operation.summary ?? ''} ${operation.description ?? ''} ${operation.operationId ?? ''}`.toLowerCase();
  if (text.includes('binary format') || text.includes('download file') || text.includes('download file version')) {
    return true;
  }

  return false;
}

function isBinaryLikeContentType(contentType: string): boolean {
  const normalized = contentType.toLowerCase();
  if (normalized.includes('json') || normalized.startsWith('text/')) {
    return false;
  }

  return [
    'application/octet-stream',
    'application/pdf',
    'image/',
    'audio/',
    'video/',
    'application/zip'
  ].some((candidate) => normalized.includes(candidate));
}

function containsBinarySchema(schema: OpenApiSchema | undefined): boolean {
  if (!schema) {
    return false;
  }

  if ((schema.type === 'string' && schema.format === 'binary') || schema.format === 'byte') {
    return true;
  }

  for (const property of Object.values(schema.properties ?? {})) {
    if (containsBinarySchema(property)) {
      return true;
    }
  }

  for (const variant of schema.oneOf ?? []) {
    if (containsBinarySchema(variant)) {
      return true;
    }
  }

  return false;
}
