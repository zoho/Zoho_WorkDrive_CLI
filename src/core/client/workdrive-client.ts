import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import LegacyFormData from 'form-data';
import { assertAllowedZohoUrl } from '../auth/datacenter.js';
import { HttpClient } from './http-client.js';
import { CliError, ExitCode } from '../errors.js';
import { assertPathAllowed } from '../security/path-guard.js';

export interface JsonApiEntity {
  id: string;
  type?: string | undefined;
  attributes?: Record<string, unknown> | undefined;
  links?: Record<string, unknown> | undefined;
}

export interface JsonApiResponse {
  data: JsonApiEntity | JsonApiEntity[];
  meta?: {
    next_page_token?: string | undefined;
    [key: string]: unknown;
  } | undefined;
}

export interface RawApiCallOptions {
  method: string;
  path: string;
  query?: Record<string, unknown> | undefined;
  headers?: Record<string, string> | undefined;
  body?: unknown;
  contentType?: string | undefined;
}

export class WorkDriveClient {
  constructor(
    private readonly http: HttpClient,
    private readonly options: Record<string, never> = {}
  ) {}

  public async callRawApi(options: RawApiCallOptions): Promise<Response> {
    const pathWithQuery = withArbitraryQuery(options.path, options.query);
    const contentType = options.contentType;
    const headers: Record<string, string> = {
      ...(options.headers ?? {})
    };

    let body: string | Uint8Array | FormData | Blob | undefined;
    if (options.body !== undefined) {
      if (isFetchFormData(options.body) || typeof options.body === 'string' || options.body instanceof Uint8Array || options.body instanceof Blob) {
        body = options.body;
      } else {
        body = JSON.stringify(options.body);
      }

      if (contentType && !headers['content-type'] && !isFetchFormData(options.body)) {
        headers['content-type'] = contentType;
      }
    }

    return this.http.requestRaw(pathWithQuery, {
      method: options.method.toUpperCase(),
      headers,
      ...(body !== undefined ? { body } : {})
    });
  }


  public async uploadFileRaw(
    parentId: string,
    localPath: string,
    remoteFileName?: string,
    onProgress?: (uploadedBytes: number, totalBytes: number) => void,
    overrideNameExist?: boolean
  ): Promise<JsonApiResponse> {
    return this.uploadMultipartRaw(
      parentId,
      localPath,
      remoteFileName,
      overrideNameExist === undefined ? undefined : { 'override-name-exist': String(overrideNameExist) },
      onProgress
    );
  }

  public async uploadVersionRaw(
    parentId: string,
    localPath: string,
    remoteFileName?: string,
    overrideNameExist = true,
    onProgress?: (uploadedBytes: number, totalBytes: number) => void
  ): Promise<JsonApiResponse> {
    return this.uploadMultipartRaw(parentId, localPath, remoteFileName, {
      'override-name-exist': String(overrideNameExist)
    }, onProgress);
  }

  private async uploadMultipartRaw(
    parentId: string,
    localPath: string,
    remoteFileName?: string,
    extraFields?: Record<string, string> | undefined,
    onProgress?: (uploadedBytes: number, totalBytes: number) => void
  ): Promise<JsonApiResponse> {
    await assertPathAllowed(localPath, 'source');
    const fileStats = await fs.stat(localPath);
    const fileSize = fileStats.size;
    const fileName = remoteFileName ?? path.basename(localPath);

    const tryUpload = async (forceRefresh: boolean): Promise<JsonApiResponse> => {
      const fileStream = createReadStream(localPath);
      let uploadedBytes = 0;
      fileStream.on('data', (chunk: Buffer | string) => {
        uploadedBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        onProgress?.(uploadedBytes, fileSize);
      });

      const form = new LegacyFormData();
      form.append('parent_id', parentId);
      form.append('filename', fileName);
      for (const [key, value] of Object.entries(extraFields ?? {})) {
        form.append(key, value);
      }
      form.append('content', fileStream, { filename: fileName, knownLength: fileSize });

      const token = await this.http.getAccessToken(forceRefresh);
      const response = await postMultipartJson(this.http.toAbsoluteUrl('/upload'), form, token);
      onProgress?.(fileSize, fileSize);
      return response;
    };

    try {
      return await tryUpload(false);
    } catch (error) {
      if (error instanceof CliError && error.exitCode === ExitCode.AuthError) {
        return tryUpload(true);
      }

      throw error;
    }
  }
}

async function postMultipartJson(url: string, form: LegacyFormData, accessToken: string): Promise<JsonApiResponse> {
  const contentLength = await getFormLength(form);
  const headers: Record<string, string> = {
    ...form.getHeaders(),
    authorization: `Zoho-oauthtoken ${accessToken}`
  };

  if (contentLength !== undefined) {
    headers['content-length'] = String(contentLength);
  }

  const endpoint = assertAllowedZohoUrl(url);
  const transport = endpoint.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const request = transport.request(
      endpoint,
      {
        method: 'POST',
        headers
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        response.on('end', () => {
          const statusCode = response.statusCode ?? 500;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const parsedBody = safeParseJson(rawBody);

          if (statusCode < 200 || statusCode >= 300) {
            reject(
              new CliError(
                buildUploadErrorMessage(statusCode, parsedBody),
                classifyUploadExitCode(statusCode),
                parsedBody
              )
            );
            return;
          }

          resolve(normalizeUploadJsonApiResponse(parsedBody));
        });
      }
    );

    request.setTimeout(300_000, () => {
      request.destroy(new Error('Upload timed out'));
    });

    request.on('error', (error) => {
      reject(new CliError('Upload request failed due to network error.', ExitCode.NetworkError, error));
    });

    form.pipe(request);
  });
}

function buildUploadErrorMessage(statusCode: number, details: unknown): string {
  if (statusCode === 409) {
    const suffix = summarizeUploadConflict(details);
    return suffix
      ? `Upload request failed (409): ${suffix}`
      : 'Upload request failed (409): A file with the same name may already exist in the target folder.';
  }

  return `Upload request failed (${statusCode})`;
}

function summarizeUploadConflict(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') {
    return undefined;
  }

  const record = details as Record<string, unknown>;
  for (const key of ['message', 'error', 'title', 'text']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }

  return undefined;
}

export function normalizeUploadJsonApiResponse(raw: unknown): JsonApiResponse {
  const record = asRecord(raw);
  if (record) {
    const data = record.data;
    const meta = asRecord(record.meta) as JsonApiResponse['meta'];
    if (Array.isArray(data)) {
      return {
        data: data.map((entity) => normalizeUploadEntity(entity)),
        meta
      };
    }
    if (data && typeof data === 'object') {
      return {
        data: normalizeUploadEntity(data),
        meta
      };
    }
  }

  if (Array.isArray(raw)) {
    return { data: raw.map((entity) => normalizeUploadEntity(entity)) };
  }

  return { data: normalizeUploadEntity(raw) };
}

function normalizeUploadEntity(raw: unknown): JsonApiEntity {
  const record = asRecord(raw);
  if (!record) {
    throw new CliError('Upload API returned an unrecognized payload.', ExitCode.ApiError, raw);
  }

  const nestedAttributes = asRecord(record.attributes);
  const attributes = nestedAttributes ?? record;
  const type = toString(record.type) ?? 'files';
  const entity = {
    id: toString(record.id) ?? '',
    type,
    attributes
  } satisfies JsonApiEntity;
  const resolvedId = resolveEntityId(entity);
  if (!resolvedId) {
    throw new CliError('Upload API returned an item without a resolvable id.', ExitCode.ApiError, raw);
  }

  return {
    id: resolvedId,
    type,
    attributes
  };
}

function getFormLength(form: LegacyFormData): Promise<number | undefined> {
  return new Promise((resolve) => {
    form.getLength((error, length) => {
      if (error) {
        resolve(undefined);
        return;
      }

      resolve(length);
    });
  });
}

function isFetchFormData(value: unknown): value is FormData {
  return typeof FormData !== 'undefined' && value instanceof FormData;
}

function classifyUploadExitCode(status: number): ExitCode {
  if (status === 401) {
    return ExitCode.AuthError;
  }
  if (status === 408 || status === 429 || status >= 500) {
    return ExitCode.NetworkError;
  }
  return ExitCode.ApiError;
}

function safeParseJson(rawBody: string): unknown {
  if (!rawBody.trim()) {
    return {};
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    return { rawBody };
  }
}

function withArbitraryQuery(pathname: string, params: Record<string, unknown> | undefined): string {
  if (!params) {
    return pathname;
  }

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    appendQueryValue(search, key, value);
  }

  return search.size > 0 ? `${pathname}?${search.toString()}` : pathname;
}

function appendQueryValue(search: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined) {
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      appendQueryValue(search, key, item);
    }
    return;
  }

  if (value !== null && typeof value === 'object') {
    search.append(key, JSON.stringify(value));
    return;
  }

  search.append(key, String(value));
}

function resolveEntityId(entity: JsonApiEntity): string | undefined {
  if (entity.id !== undefined && entity.id !== null && String(entity.id).trim() !== '') {
    return String(entity.id);
  }

  const a = entity.attributes ?? {};
  return (
    toString(a.id) ??
    toString(a.file_id) ??
    toString(a.resource_id) ??
    toString(a.folder_id) ??
    toString(a.team_folder_id)
  );
}

function toString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  return value as Record<string, unknown>;
}
