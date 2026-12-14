import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSpecOperation: vi.fn(),
  requireProfileSession: vi.fn(),
  writeJson: vi.fn(),
  writeStatus: vi.fn(),
  progress: { update: vi.fn(), stop: vi.fn() },
  assertPathAllowed: vi.fn()
}));

vi.mock('../../src/core/discovery/spec-registry.js', () => ({
  getSpecOperation: mocks.getSpecOperation
}));
vi.mock('../../src/core/session.js', () => ({
  requireProfileSession: mocks.requireProfileSession
}));
vi.mock('../../src/core/output/formatter.js', () => ({
  writeJson: mocks.writeJson,
  writeStatus: mocks.writeStatus
}));
vi.mock('../../src/core/output/progress.js', () => ({
  createProgressTracker: () => mocks.progress
}));
vi.mock('../../src/core/security/path-guard.js', () => ({
  assertPathAllowed: mocks.assertPathAllowed
}));

import {
  apiCallCommand,
  readApiOperation,
  interpolatePath,
  resolveOperationPath,
  toCompactApiBody,
  toCompactApiEnvelope,
  validateOperationScopes
} from '../../src/core/commands/api.js';
import { CliError, ExitCode } from '../../src/core/errors.js';
import type { SpecOperationRecord } from '../../src/core/discovery/spec-registry.js';
import type { DataCenter } from '../../src/types/models.js';
import type { CommandEnvironment } from '../../src/core/session.js';

function op(overrides: Record<string, unknown> = {}): SpecOperationRecord {
  return {
    operationId: 'Op_One',
    method: 'GET',
    path: '/api/v1/things/{id}',
    scopes: [],
    requestContentTypes: [],
    requestBodyAttributes: [],
    requestBodyPath: [],
    ...overrides
  } as unknown as SpecOperationRecord;
}

function makeEnv(options: Record<string, unknown> = {}): CommandEnvironment {
  return { options: { json: false, raw: false, dryRun: false, ...options } } as unknown as CommandEnvironment;
}

function fakeResponse(init: {
  status?: number;
  contentType?: string | null;
  json?: unknown;
  text?: string;
  bytes?: Buffer;
}): Response {
  return {
    status: init.status ?? 200,
    headers: { get: (name: string) => (name === 'content-type' ? init.contentType ?? null : null) },
    json: async () => init.json,
    text: async () => init.text ?? '',
    arrayBuffer: async () => {
      const b = init.bytes ?? Buffer.from('');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
  } as unknown as Response;
}

let client: { callRawApi: ReturnType<typeof vi.fn>; uploadFileRaw: ReturnType<typeof vi.fn>; uploadVersionRaw: ReturnType<typeof vi.fn> };
let session: Record<string, unknown>;
let tmp: string;

beforeEach(() => {
  mocks.assertPathAllowed.mockReset();
  mocks.assertPathAllowed.mockResolvedValue(undefined);
});

function setup(operation: SpecOperationRecord, sessionOverrides: Record<string, unknown> = {}): void {
  mocks.getSpecOperation.mockResolvedValue(operation);
  session = {
    profile: { name: 'p', scopes: [], dc: 'us' },
    tokenSet: { scope: undefined },
    client,
    ...sessionOverrides
  };
  mocks.requireProfileSession.mockResolvedValue(session);
}

beforeEach(async () => {
  vi.clearAllMocks();
  client = {
    callRawApi: vi.fn().mockResolvedValue(fakeResponse({ contentType: 'application/json', json: { ok: true } })),
    uploadFileRaw: vi.fn().mockResolvedValue({ uploaded: 'file' }),
    uploadVersionRaw: vi.fn().mockResolvedValue({ uploaded: 'version' })
  };
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cov-api-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('apiCallCommand main flow', () => {
  it('calls the API with parsed params, query and headers and prints compact envelope', async () => {
    setup(op());
    client.callRawApi.mockResolvedValue(fakeResponse({
      contentType: 'application/json',
      json: { data: { id: 1, relationships: { a: 1 }, links: {} }, list: [{ links: 1, x: 2 }] }
    }));
    await apiCallCommand(makeEnv(), 'Op_One', {
      pathParamsJson: '{"id":"a b"}',
      queryJson: '{"q":1}',
      headersJson: '{"X-A":"b"}'
    });
    expect(client.callRawApi).toHaveBeenCalledWith({
      method: 'GET',
      path: '/things/a%20b',
      query: { q: 1 },
      headers: { 'X-A': 'b' },
      body: undefined,
      contentType: undefined
    });
    expect(mocks.writeJson).toHaveBeenCalledWith(expect.objectContaining({
      status: 200,
      body: { data: { id: 1 }, list: [{ x: 2 }] }
    }));
  });

  it('rejects non-string header values', async () => {
    setup(op({ path: '/x' }));
    await expect(apiCallCommand(makeEnv(), 'Op_One', { headersJson: '{"a":1}' })).rejects.toThrow('must be strings');
  });

  it('dry-run prints status and does not call the API', async () => {
    setup(op({ path: '/x' }));
    await apiCallCommand(makeEnv({ dryRun: true }), 'Op_One', {});
    expect(mocks.writeStatus).toHaveBeenCalledWith('[dry-run] GET /x');
    expect(client.callRawApi).not.toHaveBeenCalled();
  });

  it('rethrows non-CliError failures and adds scope hints to 401/403 CliErrors', async () => {
    setup(op({ path: '/x', scopes: ['S.a'] }), { profile: { name: 'p', scopes: ['S.a'], dc: 'us' } });
    const plain = new Error('boom');
    client.callRawApi.mockRejectedValueOnce(plain);
    await expect(apiCallCommand(makeEnv(), 'Op_One', {})).rejects.toBe(plain);

    client.callRawApi.mockRejectedValueOnce(new CliError('Failed (403)', ExitCode.ApiError, { d: 1 }));
    await expect(apiCallCommand(makeEnv(), 'Op_One', {})).rejects.toThrow(/requires scopes: S\.a/);

    client.callRawApi.mockRejectedValueOnce(new CliError('Failed (401)', ExitCode.ApiError));
    await expect(apiCallCommand(makeEnv(), 'Op_One', {})).rejects.toThrow(/refresh consent/);

    const other = new CliError('Failed (500)', ExitCode.ApiError);
    client.callRawApi.mockRejectedValueOnce(other);
    await expect(apiCallCommand(makeEnv(), 'Op_One', {})).rejects.toBe(other);
  });

  it('does not add hint when operation has no scopes', async () => {
    setup(op({ path: '/x' }));
    const err = new CliError('Failed (403)', ExitCode.ApiError);
    client.callRawApi.mockRejectedValueOnce(err);
    await expect(apiCallCommand(makeEnv(), 'Op_One', {})).rejects.toBe(err);
  });

  it('writes to --out and creates directories', async () => {
    setup(op({ path: '/x' }));
    client.callRawApi.mockResolvedValue(fakeResponse({ contentType: 'application/octet-stream', bytes: Buffer.from('hello') }));
    const out = path.join(tmp, 'nested', 'file.bin');
    await apiCallCommand(makeEnv(), 'Op_One', { out });
    expect((await fs.readFile(out)).toString()).toBe('hello');
    expect(mocks.writeJson).toHaveBeenCalledWith(expect.objectContaining({ out, bytes: 5 }));
  });

  it('validates the --out destination before calling the API and writing', async () => {
    setup(op({ path: '/x' }));
    client.callRawApi.mockResolvedValue(fakeResponse({ contentType: 'application/octet-stream', bytes: Buffer.from('hello') }));
    const out = path.join(tmp, 'guarded', 'file.bin');
    await apiCallCommand(makeEnv(), 'Op_One', { out });
    expect(mocks.assertPathAllowed).toHaveBeenCalledWith(out, 'destination');

    const blocked = new CliError('Operation blocked: Hidden files or directories are not allowed.', ExitCode.UsageError);
    mocks.assertPathAllowed.mockRejectedValueOnce(blocked);
    client.callRawApi.mockClear();
    await expect(apiCallCommand(makeEnv(), 'Op_One', { out: path.join(tmp, 'blocked.bin') })).rejects.toBe(blocked);
    expect(client.callRawApi).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(tmp, 'blocked.bin'))).rejects.toThrow();
  });

  it('does not validate a destination when --out is not used', async () => {
    setup(op({ path: '/x' }));
    client.callRawApi.mockResolvedValue(fakeResponse({ contentType: 'application/json', json: {} }));
    await apiCallCommand(makeEnv(), 'Op_One', {});
    expect(mocks.assertPathAllowed).not.toHaveBeenCalled();
  });

  it('prints raw string body with and without trailing newline, and raw JSON bodies', async () => {
    setup(op({ path: '/x' }));
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    client.callRawApi.mockResolvedValueOnce(fakeResponse({ contentType: 'text/plain', text: 'abc' }));
    await apiCallCommand(makeEnv({ raw: true }), 'Op_One', {});
    expect(write).toHaveBeenCalledWith('abc');
    expect(write).toHaveBeenCalledWith('\n');

    write.mockClear();
    client.callRawApi.mockResolvedValueOnce(fakeResponse({ contentType: 'text/plain', text: 'abc\n' }));
    await apiCallCommand(makeEnv({ raw: true }), 'Op_One', {});
    expect(write).toHaveBeenCalledTimes(1);

    client.callRawApi.mockResolvedValueOnce(fakeResponse({ contentType: 'application/json', json: { a: 1 } }));
    await apiCallCommand(makeEnv({ raw: true }), 'Op_One', {});
    expect(mocks.writeJson).toHaveBeenCalledWith({ a: 1 });
  });

  it('parses various response bodies', async () => {
    setup(op({ path: '/x' }));
    const bodyOf = async (res: Response): Promise<unknown> => {
      mocks.writeJson.mockClear();
      client.callRawApi.mockResolvedValueOnce(res);
      await apiCallCommand(makeEnv(), 'Op_One', {});
      return mocks.writeJson.mock.calls[0]?.[0].body;
    };
    expect(await bodyOf(fakeResponse({ status: 204, contentType: 'application/json' }))).toBeNull();
    expect(await bodyOf(fakeResponse({ contentType: null, text: '  ' }))).toBeNull();
    expect(await bodyOf(fakeResponse({ contentType: null, text: 'hi' }))).toBe('hi');
    expect(await bodyOf(fakeResponse({ contentType: 'text/html', text: '<p>' }))).toBe('<p>');
    expect(await bodyOf(fakeResponse({ contentType: 'image/png', bytes: Buffer.from('ab') }))).toEqual({
      encoding: 'base64',
      bytes: 2,
      data: Buffer.from('ab').toString('base64')
    });
  });
});

describe('apiCallCommand body handling and content types', () => {
  it('rejects conflicting body inputs', async () => {
    setup(op({ path: '/x', method: 'POST' }));
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyJson: '{}', bodyFile: 'f' })).rejects.toThrow('not both');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: {}, bodyJson: '{}' })).rejects.toThrow('not both');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: {}, bodyFile: 'f' })).rejects.toThrow('not both');
  });

  it('sends bodyJson / bodyObject as-is for json content types', async () => {
    setup(op({ path: '/x', method: 'POST', requestContentTypes: ['application/json'] }));
    await apiCallCommand(makeEnv(), 'Op_One', { bodyJson: '{"a":1}' });
    expect(client.callRawApi.mock.calls[0]?.[0]).toMatchObject({ body: { a: 1 }, contentType: 'application/json' });
    await apiCallCommand(makeEnv(), 'Op_One', { bodyObject: { b: 2 } });
    expect(client.callRawApi.mock.calls[1]?.[0]).toMatchObject({ body: { b: 2 } });
  });

  it('reads body files as JSON or raw text', async () => {
    setup(op({ path: '/x', method: 'POST', requestContentTypes: ['application/vnd.api+json'] }));
    const jsonFile = path.join(tmp, 'a.json');
    const textFile = path.join(tmp, 'a.txt');
    await fs.writeFile(jsonFile, '{"z":1}');
    await fs.writeFile(textFile, 'plain text');
    await apiCallCommand(makeEnv(), 'Op_One', { bodyFile: jsonFile });
    expect(client.callRawApi.mock.calls[0]?.[0]).toMatchObject({ body: { z: 1 }, contentType: 'application/vnd.api+json' });
    await apiCallCommand(makeEnv(), 'Op_One', { bodyFile: textFile });
    expect(client.callRawApi.mock.calls[1]?.[0].body).toBe('plain text');
    expect(mocks.assertPathAllowed).toHaveBeenCalledWith(jsonFile, 'source');
    expect(mocks.assertPathAllowed).toHaveBeenCalledWith(textFile, 'source');
  });

  it('blocks a disallowed --body-file before reading or calling the API', async () => {
    setup(op({ path: '/x', method: 'POST', requestContentTypes: ['application/json'] }));
    const bodyFile = path.join(tmp, 'blocked.json');
    await fs.writeFile(bodyFile, '{"a":1}');
    const blocked = new CliError('Operation blocked: Hidden files or directories are not allowed.', ExitCode.UsageError);
    mocks.assertPathAllowed.mockRejectedValueOnce(blocked);
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyFile })).rejects.toBe(blocked);
    expect(client.callRawApi).not.toHaveBeenCalled();
  });

  it('builds multipart form data from bodyJson, bodyObject and bodyFile', async () => {
    const bin = path.join(tmp, 'blob.bin');
    await fs.writeFile(bin, 'bytes');
    setup(op({
      path: '/x',
      method: 'POST',
      requestContentTypes: ['multipart/form-data'],
      requestBodyPath: ['outer'],
      requestBodyAttributes: [{ name: 'file', format: 'binary' }, { name: 'plain' }]
    }));
    const payload = { file: bin, plain: 'p', n: 5, obj: { a: 1 }, skip: null, skip2: undefined };

    await apiCallCommand(makeEnv(), 'Op_One', { bodyJson: JSON.stringify(payload) });
    const form1 = client.callRawApi.mock.calls[0]?.[0].body as FormData;
    expect(form1.get('plain')).toBe('p');
    expect(form1.get('n')).toBe('5');
    expect(form1.get('obj')).toBe('{"a":1}');
    expect(form1.has('skip')).toBe(false);
    expect((form1.get('file') as File).name).toBe('blob.bin');

    await apiCallCommand(makeEnv(), 'Op_One', { bodyObject: { outer: payload } });
    expect((client.callRawApi.mock.calls[1]?.[0].body as FormData).get('plain')).toBe('p');

    const bodyFile = path.join(tmp, 'form.json');
    await fs.writeFile(bodyFile, JSON.stringify(payload));
    await apiCallCommand(makeEnv(), 'Op_One', { bodyFile });
    expect((client.callRawApi.mock.calls[2]?.[0].body as FormData).get('plain')).toBe('p');

    // body-object path traversal: non-object intermediate / missing => not an object
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: 'str' })).rejects.toThrow('must be a JSON object');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: { outer: [1] } })).rejects.toThrow('must be a JSON object');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: { outer: null } })).rejects.toThrow('must be a JSON object');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyObject: [1] })).rejects.toThrow('must be a JSON object');
  });

  it('rejects empty/non-string binary multipart fields', async () => {
    setup(op({
      path: '/x',
      requestContentTypes: ['multipart/form-data'],
      requestBodyAttributes: [{ name: 'file', format: 'binary' }]
    }));
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyJson: '{"file":5}' })).rejects.toThrow('expects a local file path');
    await expect(apiCallCommand(makeEnv(), 'Op_One', { bodyJson: '{"file":" "}' })).rejects.toThrow('expects a local file path');
  });

  it('picks content type from headers (either case), then spec order', async () => {
    setup(op({ path: '/x', requestContentTypes: ['text/csv', 'application/json'] }));
    await apiCallCommand(makeEnv(), 'Op_One', { headersJson: '{"content-type":"text/x"}' });
    expect(client.callRawApi.mock.calls[0]?.[0].contentType).toBe('text/x');
    await apiCallCommand(makeEnv(), 'Op_One', { headersJson: '{"Content-Type":"text/y"}' });
    expect(client.callRawApi.mock.calls[1]?.[0].contentType).toBe('text/y');
    await apiCallCommand(makeEnv(), 'Op_One', {});
    expect(client.callRawApi.mock.calls[2]?.[0].contentType).toBe('application/json');
    setup(op({ path: '/x', requestContentTypes: ['text/csv'] }));
    await apiCallCommand(makeEnv(), 'Op_One', {});
    expect(client.callRawApi.mock.calls[3]?.[0].contentType).toBe('text/csv');
  });
});

describe('special upload operations', () => {
  let file: string;
  beforeEach(async () => {
    file = path.join(tmp, 'up.txt');
    await fs.writeFile(file, 'content');
  });

  it('uploads a file via uploadFileRaw and reports progress', async () => {
    setup(op({ operationId: 'Upload_File', path: '/upload', method: 'POST' }));
    client.uploadFileRaw.mockImplementation(async (_p, _c, _f, cb) => {
      cb(3, 0);
      cb(100, 7);
      return { done: true };
    });
    await apiCallCommand(makeEnv(), 'Upload_File', {
      bodyObject: { parent_id: ' par ', content: file, filename: ' n.txt ', 'override-name-exist': 'no' }
    });
    expect(client.uploadFileRaw).toHaveBeenCalledWith('par', file, 'n.txt', expect.any(Function), false);
    expect(mocks.progress.update).toHaveBeenCalledWith(3);
    expect(mocks.progress.update).toHaveBeenCalledWith(7);
    expect(mocks.writeStatus).toHaveBeenCalledWith('Uploaded n.txt');
    expect(mocks.writeJson).toHaveBeenCalledWith(expect.objectContaining({ status: 200, body: { done: true } }));
  });

  it('validates the upload source and stops when it is blocked', async () => {
    setup(op({ operationId: 'Upload_File', path: '/upload', method: 'POST' }));
    client.uploadFileRaw.mockResolvedValue({ done: true });
    await apiCallCommand(makeEnv(), 'Upload_File', { bodyObject: { parent_id: 'p', content: file } });
    expect(mocks.assertPathAllowed).toHaveBeenCalledWith(file, 'source');

    const blocked = new CliError('Operation blocked: Root-owned directories are not allowed.', ExitCode.UsageError);
    mocks.assertPathAllowed.mockRejectedValueOnce(blocked);
    client.uploadFileRaw.mockClear();
    await expect(apiCallCommand(makeEnv(), 'Upload_File', { bodyObject: { parent_id: 'p', content: file } })).rejects.toBe(blocked);
    expect(client.uploadFileRaw).not.toHaveBeenCalled();
  });

  it('uploads a new version via uploadVersionRaw (bodyJson) with default filename and raw output', async () => {
    setup(op({ operationId: 'Upload_New_Version', path: '/upload', method: 'POST' }));
    client.uploadVersionRaw.mockImplementation(async (_p, _c, _f, _o, cb) => {
      cb(2, 0);
      cb(50, 7);
      return { v: 2 };
    });
    await apiCallCommand(makeEnv({ raw: true }), 'Upload_New_Version', {
      bodyJson: JSON.stringify({ parent_id: 'p', content: file, 'override-name-exist': true })
    });
    expect(client.uploadVersionRaw).toHaveBeenCalledWith('p', file, undefined, true, expect.any(Function));
    expect(mocks.writeStatus).toHaveBeenCalledWith('Uploaded up.txt');
    expect(mocks.writeJson).toHaveBeenCalledWith({ v: 2 });
  });

  it('reads upload request from bodyFile and supports boolean string variants', async () => {
    setup(op({ operationId: 'Upload_File', path: '/upload' }));
    const bodyFile = path.join(tmp, 'req.json');
    for (const [value, expected] of [['YES', true], ['0', false], ['y', true], [undefined, true], [null, true], ['', true]] as const) {
      await fs.writeFile(bodyFile, JSON.stringify({ parent_id: 'p', content: file, filename: '', 'override-name-exist': value }));
      client.uploadFileRaw.mockClear();
      await apiCallCommand(makeEnv(), 'Upload_File', { bodyFile });
      expect(client.uploadFileRaw.mock.calls[0]?.[4]).toBe(expected);
      expect(client.uploadFileRaw.mock.calls[0]?.[2]).toBeUndefined();
    }
  });

  it('validates upload request', async () => {
    setup(op({ operationId: 'Upload_File', path: '/upload' }));
    const run = (o: Parameters<typeof apiCallCommand>[2]) => apiCallCommand(makeEnv(), 'Upload_File', o);
    await expect(run({})).rejects.toThrow('Upload request body is missing');
    await expect(run({ bodyObject: null })).rejects.toThrow('must be a JSON object');
    await expect(run({ bodyObject: [1] })).rejects.toThrow('must be a JSON object');
    await expect(run({ bodyObject: 's' })).rejects.toThrow('must be a JSON object');
    await expect(run({ bodyObject: { content: file } })).rejects.toThrow("'parent_id' is required");
    await expect(run({ bodyObject: { parent_id: 'p', content: ' ' } })).rejects.toThrow("'content' is required");
    await expect(run({ bodyObject: { parent_id: 'p', content: file, 'override-name-exist': 'maybe' } })).rejects.toThrow('must be a boolean');
    await expect(run({ bodyObject: { parent_id: 'p', content: file, 'override-name-exist': 3 } })).rejects.toThrow('must be a boolean');
    await expect(run({ bodyObject: { parent_id: 'p', content: path.join(tmp, 'missing') } })).rejects.toThrow('Local file not found');
    await expect(run({ bodyObject: { parent_id: 'p', content: tmp } })).rejects.toThrow('not a file');
  });

  it('reports upload failures', async () => {
    setup(op({ operationId: 'Upload_File', path: '/upload' }));
    client.uploadFileRaw.mockRejectedValue(new Error('net'));
    await expect(apiCallCommand(makeEnv(), 'Upload_File', { bodyObject: { parent_id: 'p', content: file } })).rejects.toThrow('net');
    expect(mocks.writeStatus).toHaveBeenCalledWith('Upload failed');
    expect(mocks.progress.stop).toHaveBeenCalled();
  });
});

describe('exported helpers', () => {
  it('interpolatePath encodes and validates', () => {
    expect(interpolatePath('/a/{x}', { x: 'a/b' })).toBe('/a/a%2Fb');
    expect(() => interpolatePath('/a/{x}', {})).toThrow("Missing required path parameter 'x'");
    expect(() => interpolatePath('/a/{x}', { x: null })).toThrow('Missing');
    expect(() => interpolatePath('/a/{x}', { x: '  ' })).toThrow('Missing');
  });

  it('resolveOperationPath handles prefixes and regional hosts', () => {
    expect(resolveOperationPath(op(), '/api/v1/files', 'us')).toBe('/files');
    expect(resolveOperationPath(op(), '/other', 'us')).toBe('/other');
    const dl = op({ serverUrl: 'https://download.zoho.com/v1/' });
    const expectedDl: Record<string, string> = {
      us: 'download.zoho.com', eu: 'download.zoho.eu', in: 'download.zoho.in', au: 'download.zoho.com.au',
      jp: 'download.zoho.jp', ca: 'download.zohocloud.ca', sa: 'files.zoho.sa', xx: 'download.zoho.com'
    };
    for (const [dc, host] of Object.entries(expectedDl)) {
      expect(resolveOperationPath(dl, '/f', dc as DataCenter)).toBe(`https://${host}/v1/f`);
    }
    const api = op({ serverUrl: 'https://www.zohoapis.com/workdrive' });
    const expectedApi: Record<string, string> = {
      us: 'www.zohoapis.com', eu: 'www.zohoapis.eu', in: 'www.zohoapis.in', au: 'www.zohoapis.com.au',
      jp: 'www.zohoapis.jp', ca: 'www.zohoapis.ca', sa: 'www.zohoapis.sa', xx: 'www.zohoapis.com'
    };
    for (const [dc, host] of Object.entries(expectedApi)) {
      expect(resolveOperationPath(api, 'f', dc as DataCenter)).toBe(`https://${host}/workdrive/f`);
    }
    expect(resolveOperationPath(op({ serverUrl: 'https://example.com/x' }), '/f', 'eu')).toBe('https://example.com/x/f');
  });

  it('toCompactApiBody / toCompactApiEnvelope strip links and relationships', () => {
    expect(toCompactApiBody(null)).toBeNull();
    expect(toCompactApiBody('s')).toBe('s');
    expect(toCompactApiBody([{ links: 1, a: [1] }])).toEqual([{ a: [1] }]);
    expect(toCompactApiEnvelope({ operationId: 'o', method: 'GET', path: '/', status: 1, body: { relationships: 1, k: 1 } }).body).toEqual({ k: 1 });
  });

  it('validateOperationScopes covers all branches', () => {
    const o = { operationId: 'Op', scopes: ['A', 'B'] };
    expect(() => validateOperationScopes('p', [], undefined, { operationId: 'Op', scopes: [] })).not.toThrow();
    expect(() => validateOperationScopes('p', ['A'], undefined, o)).toThrow(/missing: B/);
    expect(() => validateOperationScopes('p', ['A', 'B'], undefined, o)).not.toThrow();
    expect(() => validateOperationScopes('p', ['A', 'B'], '   ', o)).not.toThrow();
    expect(() => validateOperationScopes('p', ['A', 'B'], 'A, B C', o)).not.toThrow();
    expect(() => validateOperationScopes('p', ['A', 'B'], 'A', o)).toThrow(/does not include: B/);
    expect(() => validateOperationScopes('p', ['workdrive.team.read'], undefined, {
      operationId: 'Op',
      scopes: ['WorkDrive.team.READ']
    })).not.toThrow();
    expect(() => validateOperationScopes('p', ['WorkDrive.team.READ'], 'workdrive.Team.read', {
      operationId: 'Op',
      scopes: ['WorkDrive.team.READ']
    })).not.toThrow();
  });
});

describe('api command helpers', () => {
  it('interpolates required path params', () => {
    expect(interpolatePath('/permissions/{permission_id}', { permission_id: 'abc-123' })).toBe('/permissions/abc-123');
  });

  it('throws when a required path param is missing', () => {
    expect(() => interpolatePath('/permissions/{permission_id}', {})).toThrow(/Missing required path parameter 'permission_id'/);
  });

  it('resolves download server overrides by datacenter', () => {
    const resolved = resolveOperationPath(
      {
        operationId: 'Download_Server_File',
        method: 'GET',
        path: '/v1/workdrive/download/{resource_id}',
        tags: [],
        parameters: [],
        requestBodyRequired: false,
        requestContentTypes: [],
        requestBodyPath: [],
        requestVariants: [],
        requestBodyAttributes: [],
        responseStatuses: ['200'],
        responseContentTypes: ['application/octet-stream'],
        hasBinaryResponse: true,
        scopes: [],
        serverUrl: 'https://download.zoho.com',
        sourceFile: 'spec.json'
      },
      '/v1/workdrive/download/file_1',
      'eu'
    );

    expect(resolved).toBe('https://download.zoho.eu/v1/workdrive/download/file_1');
  });

  it('preserves /api/v1 paths when the spec server already points at /workdrive', () => {
    const resolved = resolveOperationPath(
      {
        operationId: 'Get_Team_Setting',
        method: 'GET',
        path: '/api/v1/teams/{team_id}/settings',
        tags: [],
        parameters: [],
        requestBodyRequired: false,
        requestContentTypes: [],
        requestBodyPath: [],
        requestVariants: [],
        requestBodyAttributes: [],
        responseStatuses: ['200'],
        responseContentTypes: ['application/vnd.api+json'],
        hasBinaryResponse: false,
        scopes: [],
        serverUrl: 'https://www.zohoapis.com/workdrive',
        sourceFile: 'spec.json'
      },
      '/api/v1/teams/team_1/settings',
      'us'
    );

    expect(resolved).toBe('https://www.zohoapis.com/workdrive/api/v1/teams/team_1/settings');
  });

  it('strips /api/v1 only when using the CLI base api URL', () => {
    const resolved = resolveOperationPath(
      {
        operationId: 'Fetch_Files_Folders',
        method: 'GET',
        path: '/api/v1/files/{resource_id}',
        tags: [],
        parameters: [],
        requestBodyRequired: false,
        requestContentTypes: [],
        requestBodyPath: [],
        requestVariants: [],
        requestBodyAttributes: [],
        responseStatuses: ['200'],
        responseContentTypes: ['application/vnd.api+json'],
        hasBinaryResponse: false,
        scopes: [],
        sourceFile: 'spec.json'
      },
      '/api/v1/files/file_1',
      'us'
    );

    expect(resolved).toBe('/files/file_1');
  });

  it('validates missing profile scopes before the request', () => {
    expect(() => validateOperationScopes('default', ['WorkDrive.files.READ'], undefined, {
      operationId: 'Download_Server_File',
      scopes: ['WorkDrive.files.READ', 'ZohoFiles.files.READ']
    })).toThrowError(CliError);

    try {
      validateOperationScopes('default', ['WorkDrive.files.READ'], undefined, {
        operationId: 'Download_Server_File',
        scopes: ['WorkDrive.files.READ', 'ZohoFiles.files.READ']
      });
    } catch (error) {
      const cliError = error as CliError;
      expect(cliError.exitCode).toBe(ExitCode.AuthError);
      expect(cliError.message).toContain("Profile 'default' is missing: ZohoFiles.files.READ");
    }
  });

  it('validates token scopes when the saved token lacks a required scope', () => {
    expect(() => validateOperationScopes('default', ['WorkDrive.files.READ', 'ZohoFiles.files.READ'], 'WorkDrive.files.READ', {
      operationId: 'Download_Server_File',
      scopes: ['WorkDrive.files.READ', 'ZohoFiles.files.READ']
    })).toThrow(/saved OAuth token does not include/);
  });

  it('strips links and relationships from compact API bodies', () => {
    expect(toCompactApiBody({
      data: {
        id: 'file_1',
        type: 'files',
        attributes: {
          name: 'Report.pdf',
          permalink: 'https://example.test/file_1'
        },
        relationships: {
          comments: {
            links: {
              related: 'https://example.test/comments'
            }
          }
        },
        links: {
          self: 'https://example.test/files/file_1'
        }
      },
      links: {
        self: 'https://example.test/root'
      }
    })).toEqual({
      data: {
        id: 'file_1',
        type: 'files',
        attributes: {
          name: 'Report.pdf',
          permalink: 'https://example.test/file_1'
        }
      }
    });
  });

  it('normalizes compact envelopes while preserving status metadata', () => {
    expect(toCompactApiEnvelope({
      operationId: 'Fetch_Files_Folders',
      method: 'GET',
      path: '/files/file_1',
      status: 200,
      contentType: 'application/vnd.api+json',
      body: {
        data: {
          id: 'file_1',
          links: { self: 'https://example.test/files/file_1' }
        }
      }
    })).toEqual({
      operationId: 'Fetch_Files_Folders',
      method: 'GET',
      path: '/files/file_1',
      status: 200,
      contentType: 'application/vnd.api+json',
      body: {
        data: {
          id: 'file_1'
        }
      }
    });
  });

  it('readApiOperation returns the parsed response body instead of printing it', async () => {
    setup(op({ path: '/x' }));
    client.callRawApi.mockResolvedValueOnce(fakeResponse({ contentType: 'application/json', json: { a: 1 } }));
    await expect(readApiOperation(makeEnv({ raw: true }), 'Op_One', {})).resolves.toEqual({ a: 1 });
    expect(mocks.writeJson).not.toHaveBeenCalled();
  });
});
