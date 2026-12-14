import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => undefined) }));

import { HttpClient } from '../../src/core/client/http-client.js';
import { CliError, ExitCode } from '../../src/core/errors.js';

function res(status: number, opts: { json?: unknown; jsonThrows?: boolean; text?: string | Error } = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      if (opts.jsonThrows) throw new Error('bad json');
      return opts.json ?? {};
    },
    text: async () => {
      if (opts.text instanceof Error) throw opts.text;
      return opts.text ?? '';
    }
  };
}

describe('HttpClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let tokens: { getAccessToken: ReturnType<typeof vi.fn<(forceRefresh?: boolean) => Promise<string>>> };
  let logger: { debug: ReturnType<typeof vi.fn> };
  let client: HttpClient;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    tokens = { getAccessToken: vi.fn(async () => 'tok') };
    logger = { debug: vi.fn() };
    client = new HttpClient('https://www.zohoapis.com', tokens, logger as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function failure(promise: Promise<unknown>): Promise<CliError> {
    try {
      await promise;
    } catch (error) {
      return error as CliError;
    }
    throw new Error('expected rejection');
  }

  it('delegates token access and builds absolute URLs', async () => {
    expect(await client.getAccessToken()).toBe('tok');
    expect(tokens.getAccessToken).toHaveBeenCalledWith(false);
    await client.getAccessToken(true);
    expect(tokens.getAccessToken).toHaveBeenLastCalledWith(true);
    expect(client.toAbsoluteUrl('/x')).toBe('https://www.zohoapis.com/x');
    expect(client.toAbsoluteUrl('x')).toBe('https://www.zohoapis.com/x');
    expect(client.toAbsoluteUrl('http://other/y')).toBe('http://other/y');
  });

  it('rejects a disallowed absolute URL before requesting a token or calling fetch', async () => {
    await expect(client.getJson('https://evil.com/steal')).rejects.toMatchObject({ exitCode: ExitCode.UsageError });
    await expect(client.getJson('http://www.zohoapis.com/x')).rejects.toMatchObject({ exitCode: ExitCode.UsageError });
    expect(tokens.getAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getJson returns parsed body and sets headers', async () => {
    fetchMock.mockResolvedValue(res(200, { json: { a: 1 } }));
    expect(await client.getJson('/p')).toEqual({ a: 1 });
    const init = fetchMock.mock.calls[0]![1];
    expect(init.headers.authorization).toBe('Zoho-oauthtoken tok');
    expect(init.redirect).toBe('error');
  });

  it('returns undefined for 204 and expectEmpty', async () => {
    fetchMock.mockResolvedValueOnce(res(204));
    expect(await client.getJson('/p')).toBeUndefined();
    fetchMock.mockResolvedValueOnce(res(200));
    expect(await client.getJson('/p', { expectEmpty: true })).toBeUndefined();
  });

  it('merges custom headers in requestRaw', async () => {
    fetchMock.mockResolvedValue(res(200));
    await client.requestRaw('/p', { method: 'POST', headers: { 'x-a': '1' } });
    expect(fetchMock.mock.calls[0]![1].headers['x-a']).toBe('1');
  });

  it('fails with AuthError on 401', async () => {
    fetchMock.mockResolvedValue(res(401, { json: { message: 'nope' } }));
    const err = await failure(client.requestRaw('/p', { method: 'GET' }));
    expect(err.exitCode).toBe(ExitCode.AuthError);
    expect(err.message).toContain('nope');
  });

  it('retries on 5xx and 429 then succeeds', async () => {
    fetchMock.mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(200));
    const r = await client.requestRaw('/p', { method: 'GET' });
    expect(r.status).toBe(200);
  });

  it('fails with NetworkError after exhausting 5xx retries', async () => {
    fetchMock.mockResolvedValue(res(500, { json: { error: 'down' } }));
    const err = await failure(client.requestRaw('/p', { method: 'GET' }, { retries: 1 }));
    expect(err.exitCode).toBe(ExitCode.NetworkError);
  });

  it('classifies 408 as network and 4xx as api errors', async () => {
    fetchMock.mockResolvedValueOnce(res(408));
    expect((await failure(client.requestRaw('/p', { method: 'GET' }))).exitCode).toBe(ExitCode.NetworkError);
    fetchMock.mockResolvedValueOnce(res(404));
    const err = await failure(client.requestRaw('/p', { method: 'GET' }));
    expect(err.exitCode).toBe(ExitCode.ApiError);
    expect(err.message).toBe('WorkDrive API request failed (404)');
  });

  it('retries network failures then reports NetworkError', async () => {
    fetchMock.mockRejectedValue(new Error('econn'));
    const err = await failure(client.requestRaw('/p', { method: 'GET' }, { retries: 2 }));
    expect(err.message).toBe('Network request failed after retries');
    expect(err.exitCode).toBe(ExitCode.NetworkError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('recovers from a transient network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(res(200));
    expect((await client.requestRaw('/p', { method: 'GET' })).status).toBe(200);
  });

  describe('error detail summarization', () => {
    async function msg(r: ReturnType<typeof res>): Promise<string> {
      fetchMock.mockResolvedValueOnce(r);
      return (await failure(client.requestRaw('/p', { method: 'GET' }))).message;
    }

    it('handles message/error/title, numbers and booleans', async () => {
      expect(await msg(res(400, { json: { message: ' m ' } }))).toBe('WorkDrive API request failed (400): m');
      expect(await msg(res(400, { json: { error: 42 } }))).toContain(': 42');
      expect(await msg(res(400, { json: { title: true } }))).toContain(': true');
    });

    it('handles errors arrays', async () => {
      expect(await msg(res(400, { json: { errors: [{ title: 't' }] } }))).toContain(': t');
      expect(await msg(res(400, { json: { errors: [{ message: 'mm' }] } }))).toContain(': mm');
      expect(await msg(res(400, { json: { errors: [{ id: 'i' }] } }))).toContain(': i');
      expect(await msg(res(400, { json: { errors: [] } }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: { errors: ['str'] } }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: { errors: [null] } }))).toBe('WorkDrive API request failed (400)');
    });

    it('handles text fallback and unusable details', async () => {
      expect(await msg(res(400, { json: { text: '  hello  ' } }))).toContain(': hello');
      expect(await msg(res(400, { json: { text: '   ' } }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: { message: '   ' } }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: { message: {} } }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: 'plain' }))).toBe('WorkDrive API request failed (400)');
      expect(await msg(res(400, { json: null }))).toBe('WorkDrive API request failed (400)');
    });

    it('falls back to response text when JSON parsing fails', async () => {
      expect(await msg(res(400, { jsonThrows: true, text: 'oops' }))).toContain(': oops');
      expect(await msg(res(400, { jsonThrows: true, text: new Error('t') }))).toBe('WorkDrive API request failed (400)');
    });
  });

  it('fails with NetworkError when no attempts are made (negative retries)', async () => {
    const error = await failure(client.requestRaw('/x', { method: 'GET' }, { retries: -1 }));
    expect(error.exitCode).toBe(ExitCode.NetworkError);
    expect(error.message).toBe('Unexpected request state');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
