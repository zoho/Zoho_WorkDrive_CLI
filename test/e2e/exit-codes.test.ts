import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliError, ExitCode, toCliError } from '../../src/core/errors.js';
import { HttpClient } from '../../src/core/client/http-client.js';
import { Logger } from '../../src/core/output/logger.js';

const logger = new Logger(false);
const tokenProvider = {
  getAccessToken: vi.fn(async () => 'token')
};

describe('toCliError', () => {
  it('maps commander errors to usage exit code', () => {
    const error = Object.assign(new Error('Unknown option'), { code: 'commander.unknownOption' });
    const mapped = toCliError(error);
    expect(mapped.exitCode).toBe(ExitCode.UsageError);
  });
});

describe('HttpClient error classification', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps permanent 4xx (e.g. 404) responses to ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ errors: [{ title: 'Not found' }] }), {
          status: 404,
          headers: { 'content-type': 'application/json' }
        })
      )
    );

    const client = new HttpClient('https://www.zohoapis.com/workdrive/api/v1', tokenProvider, logger);
    await expect(client.getJson('/missing', { retries: 0 })).rejects.toMatchObject({
      exitCode: ExitCode.ApiError
    });
  });

  it('maps 401 responses to AuthError after refresh retry fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ errors: [{ title: 'Unauthorized' }] }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      )
    );

    const client = new HttpClient('https://www.zohoapis.com/workdrive/api/v1', tokenProvider, logger);
    await expect(client.getJson('/protected', { retries: 1 })).rejects.toMatchObject({
      exitCode: ExitCode.AuthError
    });
  });

  it('maps transient 429 responses to NetworkError after retries exhausted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ errors: [{ title: 'Too many requests' }] }), {
          status: 429,
          headers: { 'content-type': 'application/json' }
        })
      )
    );

    const client = new HttpClient('https://www.zohoapis.com/workdrive/api/v1', tokenProvider, logger);
    await expect(client.getJson('/throttled', { retries: 0 })).rejects.toMatchObject({
      exitCode: ExitCode.NetworkError
    });
  });

  it('maps transient 5xx responses to NetworkError after retries exhausted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ errors: [{ title: 'Bad gateway' }] }), {
          status: 502,
          headers: { 'content-type': 'application/json' }
        })
      )
    );

    const client = new HttpClient('https://www.zohoapis.com/workdrive/api/v1', tokenProvider, logger);
    await expect(client.getJson('/upstream', { retries: 0 })).rejects.toMatchObject({
      exitCode: ExitCode.NetworkError
    });
  });
});

describe('CliError', () => {
  it('preserves the exit code when re-wrapped', () => {
    const original = new CliError('boom', ExitCode.NetworkError);
    expect(toCliError(original).exitCode).toBe(ExitCode.NetworkError);
  });
});
