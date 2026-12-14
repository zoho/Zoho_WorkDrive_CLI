import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import LegacyFormData from 'form-data';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fsMode = vi.hoisted(() => ({ encoding: undefined as BufferEncoding | undefined }));
const guard = vi.hoisted(() => ({ assertPathAllowed: vi.fn() }));

vi.mock('../../src/core/security/path-guard.js', () => ({ assertPathAllowed: guard.assertPathAllowed }));

vi.mock('../../src/core/auth/datacenter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/auth/datacenter.js')>();
  return {
    ...actual,
    assertAllowedZohoUrl: (url: string) =>
      url.startsWith('http://127.0.0.1:') ? new URL(url) : actual.assertAllowedZohoUrl(url)
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const createReadStream = (p: string, o?: object) =>
    actual.createReadStream(p, fsMode.encoding ? { ...(o ?? {}), encoding: fsMode.encoding } : o);
  return { ...actual, createReadStream, default: { ...actual, createReadStream } };
});

import { WorkDriveClient, normalizeUploadJsonApiResponse } from '../../src/core/client/workdrive-client.js';
import { HttpClient } from '../../src/core/client/http-client.js';
import { CliError, ExitCode } from '../../src/core/errors.js';
import { Logger } from '../../src/core/output/logger.js';

type Responder = (req: http.IncomingMessage, res: http.ServerResponse) => void;

describe('WorkDriveClient', () => {
  let server: http.Server;
  let port = 0;
  let responders: Responder[] = [];
  let received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  let tmpDir: string;
  let filePath: string;
  let getToken: ReturnType<typeof vi.fn>;
  let requestRaw: ReturnType<typeof vi.fn>;
  let client: WorkDriveClient;

  beforeAll(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wd-cov-'));
    filePath = path.join(tmpDir, 'hello.txt');
    await fsp.writeFile(filePath, 'hello world');
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        const responder = responders.shift();
        if (responder) {
          responder(req, res);
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: '1', type: 'files' }] }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    responders = [];
    received = [];
    fsMode.encoding = undefined;
    getToken = vi.fn(async () => 'tok');
    requestRaw = vi.fn(async () => new Response('ok'));
    const fake = {
      requestRaw,
      getAccessToken: getToken,
      toAbsoluteUrl: (p: string) => `http://127.0.0.1:${port}${p}`
    };
    client = new WorkDriveClient(fake as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const reply = (status: number, body: string): Responder => (_req, res) => {
    res.writeHead(status);
    res.end(body);
  };

  describe('callRawApi', () => {
    it('passes through path when no query or an empty query', async () => {
      await client.callRawApi({ method: 'get', path: '/a' });
      expect(requestRaw).toHaveBeenLastCalledWith('/a', { method: 'GET', headers: {} });
      await client.callRawApi({ method: 'get', path: '/a', query: { x: undefined } });
      expect(requestRaw.mock.calls[1]![0]).toBe('/a');
    });

    it('serializes query values', async () => {
      await client.callRawApi({
        method: 'get',
        path: '/a',
        query: { s: 'v', n: 1, arr: ['x', ['y']], obj: { k: 1 }, nul: null, u: undefined }
      });
      const url = requestRaw.mock.calls[0]![0] as string;
      const params = new URL(url, 'http://h').searchParams;
      expect(params.getAll('arr')).toEqual(['x', 'y']);
      expect(params.get('obj')).toBe('{"k":1}');
      expect(params.get('nul')).toBe('null');
      expect(params.get('n')).toBe('1');
      expect(params.has('u')).toBe(false);
    });

    it('handles body kinds and content types', async () => {
      await client.callRawApi({ method: 'post', path: '/a', body: 'str', contentType: 'text/plain' });
      expect(requestRaw.mock.calls[0]![1]).toMatchObject({ body: 'str', headers: { 'content-type': 'text/plain' } });

      await client.callRawApi({ method: 'post', path: '/a', body: new Uint8Array([1]) });
      expect(requestRaw.mock.calls[1]![1].body).toBeInstanceOf(Uint8Array);

      await client.callRawApi({ method: 'post', path: '/a', body: new Blob(['x']) });
      expect(requestRaw.mock.calls[2]![1].body).toBeInstanceOf(Blob);

      await client.callRawApi({ method: 'post', path: '/a', body: { a: 1 }, contentType: 'application/json' });
      expect(requestRaw.mock.calls[3]![1]).toMatchObject({ body: '{"a":1}', headers: { 'content-type': 'application/json' } });

      await client.callRawApi({
        method: 'post', path: '/a', body: { a: 1 }, contentType: 'application/json', headers: { 'content-type': 'x/y' }
      });
      expect(requestRaw.mock.calls[4]![1].headers['content-type']).toBe('x/y');

      const fd = new FormData();
      fd.append('a', 'b');
      await client.callRawApi({ method: 'post', path: '/a', body: fd, contentType: 'multipart/form-data' });
      expect(requestRaw.mock.calls[5]![1].body).toBe(fd);
      expect(requestRaw.mock.calls[5]![1].headers['content-type']).toBeUndefined();

      await client.callRawApi({ method: 'post', path: '/a', body: { a: 1 } });
      expect(requestRaw.mock.calls[6]![1].headers['content-type']).toBeUndefined();
    });

    it('treats FormData as plain object when FormData is unavailable', async () => {
      vi.stubGlobal('FormData', undefined);
      try {
        await client.callRawApi({ method: 'post', path: '/a', body: { a: 1 } });
        expect(requestRaw.mock.calls[0]![1].body).toBe('{"a":1}');
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('uploads', () => {
    beforeEach(() => {
      guard.assertPathAllowed.mockReset();
      guard.assertPathAllowed.mockResolvedValue(undefined);
    });

    it('validates the local file before any request and stops when blocked', async () => {
      await client.uploadFileRaw('p1', filePath);
      expect(guard.assertPathAllowed).toHaveBeenCalledWith(filePath, 'source');

      const blocked = new CliError('Operation blocked: Hidden files or directories are not allowed.', ExitCode.UsageError);
      guard.assertPathAllowed.mockRejectedValueOnce(blocked);
      received = [];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toBe(blocked);
      expect(received).toHaveLength(0);
    });

    it('uploads a file successfully and reports progress', async () => {
      const progress = vi.fn();
      const result = await client.uploadFileRaw('p1', filePath, undefined, progress);
      expect(result.data).toEqual([{ id: '1', type: 'files', attributes: { id: '1', type: 'files' } }]);
      expect(progress).toHaveBeenLastCalledWith(11, 11);
      expect(received[0]!.headers.authorization).toBe('Zoho-oauthtoken tok');
      expect(received[0]!.body).toContain('name="filename"');
      expect(received[0]!.body).toContain('hello.txt');
      expect(received[0]!.body).not.toContain('override-name-exist');
    });

    it('works without a progress callback and with a custom name and override flag', async () => {
      await client.uploadFileRaw('p1', filePath, 'remote.txt', undefined, false);
      expect(received[0]!.body).toContain('remote.txt');
      expect(received[0]!.body).toContain('override-name-exist');
      expect(received[0]!.body).toContain('false');
    });

    it('supports string chunks from the file stream', async () => {
      fsMode.encoding = 'utf8';
      const progress = vi.fn();
      await client.uploadFileRaw('p1', filePath, undefined, progress);
      expect(progress).toHaveBeenCalled();
    });

    it('uploads a new version with default and explicit override', async () => {
      await client.uploadVersionRaw('p1', filePath);
      expect(received[0]!.body).toContain('true');
      await client.uploadVersionRaw('p1', filePath, 'v.txt', false, vi.fn());
      expect(received[1]!.body).toContain('v.txt');
    });

    it('retries once with a refreshed token after 401', async () => {
      responders = [reply(401, '{}')];
      await client.uploadFileRaw('p1', filePath);
      expect(getToken).toHaveBeenNthCalledWith(1, false);
      expect(getToken).toHaveBeenNthCalledWith(2, true);
      expect(received).toHaveLength(2);
    });

    it('fails with AuthError when the retry also gets 401', async () => {
      responders = [reply(401, '{}'), reply(401, '{}')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({ exitCode: ExitCode.AuthError });
    });

    it('reports 409 conflicts with and without details', async () => {
      responders = [reply(409, JSON.stringify({ message: ' dup ' }))];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('Upload request failed (409): dup');
      responders = [reply(409, '')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('A file with the same name may already exist');
      responders = [reply(409, '"just a string"')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('A file with the same name may already exist');
      responders = [reply(409, JSON.stringify({ message: '  ', error: 'e1' }))];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('(409): e1');
      responders = [reply(409, 'not json')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('(409): ');
      responders = [reply(409, JSON.stringify({ other: 1 }))];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toThrow('A file with the same name may already exist');
    });

    it('classifies other upload failures', async () => {
      responders = [reply(500, '{}')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({
        message: 'Upload request failed (500)', exitCode: ExitCode.NetworkError
      });
      responders = [reply(408, '{}')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({ exitCode: ExitCode.NetworkError });
      responders = [reply(429, '{}')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({ exitCode: ExitCode.NetworkError });
      responders = [reply(400, '{}')];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({ exitCode: ExitCode.ApiError });
    });

    it('refuses to upload with a token to a non-Zoho host', async () => {
      const fake = { requestRaw, getAccessToken: getToken, toAbsoluteUrl: () => 'https://evil.com/upload' };
      const evilClient = new WorkDriveClient(fake as never);
      await expect(evilClient.uploadFileRaw('p1', filePath)).rejects.toMatchObject({ exitCode: ExitCode.UsageError });
      expect(received).toHaveLength(0);
    });

    it('wraps network errors', async () => {
      responders = [(req) => { req.socket.destroy(); }];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({
        message: 'Upload request failed due to network error.', exitCode: ExitCode.NetworkError
      });
    });

    it('proceeds without content-length when length is unknown', async () => {
      vi.spyOn(LegacyFormData.prototype, 'getLength').mockImplementation(function (cb: (e: Error | null, l: number) => void) {
        cb(new Error('no length'), 0);
      } as never);
      await client.uploadFileRaw('p1', filePath);
      expect(received[0]!.headers['content-length']).toBeUndefined();
    });

    it('destroys the request on timeout', async () => {
      vi.spyOn(http.ClientRequest.prototype, 'setTimeout').mockImplementation(function (this: http.ClientRequest, _ms: number, cb?: () => void) {
        setImmediate(() => cb?.());
        return this;
      });
      responders = [() => { /* never respond */ }];
      await expect(client.uploadFileRaw('p1', filePath)).rejects.toMatchObject({
        message: 'Upload request failed due to network error.'
      });
    });

    it('uses https transport and tolerates string chunks and missing status code', async () => {
      const fake = {
        requestRaw,
        getAccessToken: getToken,
        toAbsoluteUrl: () => 'https://www.zohoapis.com/upload'
      };
      const httpsClient = new WorkDriveClient(fake as never);
      vi.spyOn(https, 'request').mockImplementation(((_url: unknown, _opts: unknown, cb: (r: EventEmitter) => void) => {
        const sink = new PassThrough();
        (sink as unknown as { setTimeout: () => void }).setTimeout = () => undefined;
        sink.resume();
        sink.on('finish', () => {
          const response = new EventEmitter();
          cb(response);
          response.emit('data', '{"data":{"id":"z"}}');
          response.emit('end');
        });
        return sink;
      }) as never);
      await expect(httpsClient.uploadFileRaw('p1', filePath)).rejects.toMatchObject({
        message: 'Upload request failed (500)'
      });
      expect(https.request).toHaveBeenCalled();
    });
  });

  describe('normalizeUploadJsonApiResponse', () => {
    it('normalizes arrays under data, with meta', () => {
      const r = normalizeUploadJsonApiResponse({ data: [{ id: 1, type: 'folders', attributes: { n: 1 } }], meta: { next_page_token: 't' } });
      expect(r).toEqual({ data: [{ id: '1', type: 'folders', attributes: { n: 1 } }], meta: { next_page_token: 't' } });
    });

    it('normalizes a single data object', () => {
      const r = normalizeUploadJsonApiResponse({ data: { id: 'a' } });
      expect(r.data).toEqual({ id: 'a', type: 'files', attributes: { id: 'a' } });
      expect(r.meta).toBeUndefined();
    });

    it('normalizes a top-level array', () => {
      expect(normalizeUploadJsonApiResponse([{ id: 'a' }]).data).toHaveLength(1);
    });

    it('normalizes a bare object without data', () => {
      expect(normalizeUploadJsonApiResponse({ id: 'a' }).data).toMatchObject({ id: 'a' });
      expect(normalizeUploadJsonApiResponse({ data: 'x', id: true }).data).toMatchObject({ id: 'true' });
    });

    it('resolves ids from attribute fields', () => {
      for (const key of ['id', 'file_id', 'resource_id', 'folder_id', 'team_folder_id']) {
        const r = normalizeUploadJsonApiResponse({ attributes: { [key]: 7 } });
        expect((r.data as { id: string }).id).toBe('7');
      }
      expect((normalizeUploadJsonApiResponse({ id: '  ', attributes: { id: 'q' } }).data as { id: string }).id).toBe('q');
    });

    it('throws on unrecognized payloads and unresolvable ids', () => {
      expect(() => normalizeUploadJsonApiResponse('str')).toThrow(CliError);
      expect(() => normalizeUploadJsonApiResponse({ data: ['str'] })).toThrow('unrecognized payload');
      expect(() => normalizeUploadJsonApiResponse({ data: {} })).toThrow('without a resolvable id');
      expect(() => normalizeUploadJsonApiResponse({ attributes: { id: {} } })).toThrow('without a resolvable id');
    });
  });
});

describe('normalizeUploadJsonApiResponse', () => {
  it('keeps a standard JSON:API upload response intact', () => {
    const raw = {
      data: {
        id: 'file_1',
        type: 'files',
        attributes: {
          name: 'README.md'
        }
      }
    };

    expect(normalizeUploadJsonApiResponse(raw)).toEqual(raw);
  });

  it('wraps a flat upload payload into JSON:API data', () => {
    const raw = {
      resource_id: 'file_2',
      name: 'README.md',
      parent_id: 'folder_1'
    };

    expect(normalizeUploadJsonApiResponse(raw)).toEqual({
      data: {
        id: 'file_2',
        type: 'files',
        attributes: {
          resource_id: 'file_2',
          name: 'README.md',
          parent_id: 'folder_1'
        }
      }
    });
  });

  it('fills missing entity ids from nested attributes', () => {
    const raw = {
      data: {
        type: 'files',
        attributes: {
          file_id: 'file_3',
          name: 'README.md'
        }
      }
    };

    expect(normalizeUploadJsonApiResponse(raw)).toEqual({
      data: {
        id: 'file_3',
        type: 'files',
        attributes: {
          file_id: 'file_3',
          name: 'README.md'
        }
      }
    });
  });
});

describe('WorkDriveClient', () => {
  const logger = new Logger(false);
  const tokenProvider = {
    getAccessToken: vi.fn(async () => 'token')
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('sends arbitrary API calls through callRawApi', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: { id: 'label_1', type: 'labels' } }), {
        status: 200,
        headers: { 'content-type': 'application/vnd.api+json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new WorkDriveClient(new HttpClient('https://www.zohoapis.com/workdrive/api/v1', tokenProvider, logger));
    const response = await client.callRawApi({
      method: 'POST',
      path: '/labels',
      contentType: 'application/vnd.api+json',
      body: {
        data: {
          type: 'labels',
          attributes: {
            name: 'Design',
            color: 'FBE983'
          }
        }
      }
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(input).toBe('https://www.zohoapis.com/workdrive/api/v1/labels');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'content-type': 'application/vnd.api+json'
    });
    expect(JSON.parse(String(init.body))).toEqual({
      data: {
        type: 'labels',
        attributes: {
          name: 'Design',
          color: 'FBE983'
        }
      }
    });
  });


});
