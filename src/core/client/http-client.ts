import { setTimeout as sleep } from 'node:timers/promises';
import { assertAllowedZohoUrl } from '../auth/datacenter.js';
import { CliError, ExitCode } from '../errors.js';
import { type Logger } from '../output/logger.js';

interface RequestOptions {
  expectEmpty?: boolean;
  retries?: number;
}

export interface TokenProvider {
  getAccessToken(forceRefresh?: boolean): Promise<string>;
}

export class HttpClient {
  constructor(
    private readonly baseUrl: string,
    private readonly tokens: TokenProvider,
    private readonly logger: Logger
  ) {}

  public async getAccessToken(forceRefresh = false): Promise<string> {
    return this.tokens.getAccessToken(forceRefresh);
  }

  public toAbsoluteUrl(path: string): string {
    return this.toUrl(path);
  }

  public async getJson<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>(path, { method: 'GET' }, options);
  }

  public async requestRaw(path: string, init: RequestInit, options: RequestOptions = {}): Promise<Response> {
    const retries = options.retries ?? 3;
    const url = assertAllowedZohoUrl(this.toUrl(path)).toString();

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const token = await this.tokens.getAccessToken();

      try {
        const response = await fetch(url, {
          ...init,
          redirect: 'error',
          headers: {
            accept: 'application/vnd.api+json',
            'z-useragent': 'WorkDrive-CLI',
            ...(init.headers ?? {}),
            authorization: `Zoho-oauthtoken ${token}`
          }
        });

        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
          await sleep(2 ** attempt * 150);
          continue;
        }

        if (!response.ok) {
          const body = await safeJson(response);
          throw new CliError(
            buildErrorMessage('WorkDrive API request failed', response.status, body),
            classifyHttpExitCode(response.status),
            body
          );
        }

        return response;
      } catch (error) {
        if (error instanceof CliError) {
          throw error;
        }

        if (attempt >= retries) {
          throw new CliError('Network request failed after retries', ExitCode.NetworkError, error);
        }
      }
    }

    throw new CliError('Unexpected request state', ExitCode.NetworkError);
  }

  private async request<T>(path: string, init: RequestInit, options: RequestOptions = {}): Promise<T> {
    const response = await this.requestRaw(path, init, options);

    if (options.expectEmpty || response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  private toUrl(path: string): string {
    if (/^https?:\/\//.test(path)) {
      return path;
    }

    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${this.baseUrl}${normalizedPath}`;
  }
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return { status: response.status, text: await response.text().catch(() => '') };
  }
}

function classifyHttpExitCode(status: number): ExitCode {
  if (status === 401) {
    return ExitCode.AuthError;
  }
  if (status === 408 || status === 429 || status >= 500) {
    return ExitCode.NetworkError;
  }
  return ExitCode.ApiError;
}

function buildErrorMessage(prefix: string, status: number, details: unknown): string {
  const suffix = summarizeErrorDetails(details);
  return suffix ? `${prefix} (${status}): ${suffix}` : `${prefix} (${status})`;
}

function summarizeErrorDetails(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') {
    return undefined;
  }

  const direct = asString(
    (details as Record<string, unknown>).message ??
    (details as Record<string, unknown>).error ??
    (details as Record<string, unknown>).title
  );
  if (direct) {
    return direct;
  }

  const errors = (details as Record<string, unknown>).errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0];
    if (first && typeof first === 'object') {
      return asString(
        (first as Record<string, unknown>).title ??
        (first as Record<string, unknown>).message ??
        (first as Record<string, unknown>).id
      );
    }
  }

  const text = asString((details as Record<string, unknown>).text);
  return text?.trim() ? text.trim().slice(0, 240) : undefined;
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim();
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return undefined;
}
