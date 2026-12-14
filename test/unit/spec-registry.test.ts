import fsReal from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  failReaddir: false,
  failFileUrl: false,
  emptySyncReaddirOnCall: 0,
  syncReaddirCalls: 0,
  emptyAsyncReaddir: false,
  cacheDir: ''
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const wrapped = {
    ...actual,
    readdirSync: ((...args: unknown[]) => {
      if (hooks.failReaddir) {
        throw new Error('boom');
      }
      if (hooks.emptySyncReaddirOnCall > 0 && ++hooks.syncReaddirCalls === hooks.emptySyncReaddirOnCall) {
        return [];
      }
      return (actual.readdirSync as (...a: unknown[]) => unknown)(...args);
    }) as typeof actual.readdirSync
  };
  return { ...wrapped, default: wrapped };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const wrapped = {
    ...actual,
    readdir: ((...args: unknown[]) => {
      if (hooks.emptyAsyncReaddir) {
        return Promise.resolve([]);
      }
      return (actual.readdir as (...a: unknown[]) => unknown)(...args);
    }) as typeof actual.readdir
  };
  return { ...wrapped, default: wrapped };
});

vi.mock('node:url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:url')>();
  return {
    ...actual,
    fileURLToPath: (...args: Parameters<typeof actual.fileURLToPath>) => {
      if (hooks.failFileUrl) {
        throw new Error('bad url');
      }
      return actual.fileURLToPath(...args);
    }
  };
});

vi.mock('../../src/infra/config/paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/infra/config/paths.js')>();
  return { ...actual, getSpecsCacheDir: () => hooks.cacheDir };
});

import {
  clearSpecRegistryCache,
  getSpecOperation,
  loadSpecRegistry,
  loadSpecRegistrySync
} from '../../src/core/discovery/spec-registry.js';

const specA = {
  openapi: '3.0.0',
  servers: [{ url: '  ' }, { url: ' https://spec.example.com ' }],
  paths: {
    '/null': null,
    '/noid': { get: { summary: 'no id' } },
    '/full': {
      post: {
        operationId: 'Full_Op',
        summary: 's',
        description: 'd',
        tags: ['T'],
        parameters: [{ name: 'p', in: 'query' }],
        security: [{ oauth: ['scope.a', 'scope.b'] }, { oauth: ['scope.a'] }],
        servers: [{ url: 'https://op.example.com' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: { ex: 1 },
              schema: {
                oneOf: [
                  { title: ' Titled ', example: { v: 1 }, properties: { a: { type: 'string' } } },
                  { properties: { data: { title: 'DataTitle', example: { n: 2 }, type: 'object', properties: { x: { type: 'integer' } } } } },
                  { properties: { data: { title: '  ' } } },
                  { title: '   ' },
                  { properties: [] }
                ]
              }
            }
          }
        },
        responses: {
          '200': { description: 'ok', content: { 'application/json': { schema: { type: 'object' } }, '': {}, 'application/octet-stream': {} } }
        }
      }
    },
    '/examples': {
      put: {
        operationId: 'Ex_Schema',
        requestBody: { content: { 'a/b': { schema: { example: 'schemaEx' } } } }
      },
      patch: {
        operationId: 'Ex_Examples',
        requestBody: {
          content: {
            'a/b': { examples: { none: { summary: 'x' }, yes: { value: 'exVal' } } }
          }
        }
      },
      delete: {
        operationId: 'Ex_None',
        requestBody: { content: { 'a/b': {}, 'c/d': { examples: { none: {} } } } }
      }
    },
    '/shape': {
      post: {
        operationId: 'Shape_Op',
        requestBody: {
          content: {
            'a/b': {},
            'application/json': {
              schema: {
                type: 'object',
                required: ['top'],
                properties: {
                  top: { type: 'string', format: 'f', description: 'desc' },
                  top2: { enum: ['a'] },
                  nul: null,
                  skip: { type: 'array' },
                  a: { properties: { one: { type: 'string' } } },
                  b: { type: 'object', properties: { one: { type: 'string' } } },
                  c: { properties: { one: { type: 'string' }, two: { type: 'number' } } },
                  d: { oneOf: [{ properties: { z: { type: 'boolean' } } }] },
                  e: { type: 'object', properties: { nul: null, jsonObj: { type: 'object', example: { x: 1 } }, jsonStr: { type: 'array', example: '[1]' }, inner: { type: 'object', properties: { deep: { type: 'string' } } } } },
                  f: { type: 'object' },
                  g: { properties: { skipOnly: { type: 'array' } } }
                }
              }
            }
          }
        }
      }
    },
    '/shape-none': {
      post: {
        operationId: 'Shape_None',
        requestBody: { content: { 'a/b': { schema: { type: 'object', properties: { arr: { type: 'array' } } } } } }
      }
    }
  }
};

const specB = {
  paths: {
    '/bin1': { get: { operationId: 'Bin_Pdf', responses: { '200': { content: { 'application/pdf': {} } } } } },
    '/bin2': { get: { operationId: 'Bin_Json_Schema', responses: { '200': { content: { 'application/json': { schema: { type: 'string', format: 'binary' } } } } } } },
    '/bin3': { get: { operationId: 'Bin_Byte', responses: { '200': { content: { 'application/json': { schema: { format: 'byte' } } } } } } },
    '/bin4': { get: { operationId: 'Bin_Nested', responses: { '200': { content: { 'application/json': { schema: { properties: { f: { type: 'string', format: 'binary' } } } } } } } } },
    '/bin5': { get: { operationId: 'Bin_OneOf', responses: { '200': { content: { 'application/json': { schema: { oneOf: [{ type: 'string' }, { format: 'byte' }] } } } } } } },
    '/bin6': { get: { operationId: 'Bin_Text', summary: 'Returns binary format data', responses: {} } },
    '/bin7': { get: { operationId: 'x', description: 'Please download file now' } },
    '/bin8': {
      get: {
        operationId: 'Not_Bin',
        responses: {
          '200': { content: { 'text/plain': {}, 'application/xml': {}, 'application/json': { schema: { properties: { n: { type: 'string' } }, oneOf: [{ type: 'object' }] } }, nul: null } }
        }
      }
    }
  }
};

let tmp: string;
const savedEnv = { ...process.env };
const savedArgv1 = process.argv[1];

function writeSpecs(dir: string, files: Record<string, unknown>): void {
  fsReal.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fsReal.writeFileSync(path.join(dir, name), JSON.stringify(body));
  }
}

beforeEach(() => {
  clearSpecRegistryCache();
  hooks.failReaddir = false;
  hooks.emptySyncReaddirOnCall = 0;
  hooks.syncReaddirCalls = 0;
  hooks.emptyAsyncReaddir = false;
  tmp = fsReal.mkdtempSync(path.join(os.tmpdir(), 'cov-spec-'));
  hooks.cacheDir = path.join(tmp, 'cache');
  process.env.WD_CLI_TEST = '1';
  delete process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS;
});

afterEach(() => {
  process.env = { ...savedEnv };
  process.argv[1] = savedArgv1 as string;
  clearSpecRegistryCache();
  fsReal.rmSync(tmp, { recursive: true, force: true });
});

describe('spec registry parsing (synthetic specs)', () => {
  it('parses operations async and caches the result', async () => {
    const dir = hooks.cacheDir;
    delete process.env.WD_CLI_TEST;
    writeSpecs(dir, { 'a.json': specA, 'b.json': specB, 'ignore.txt': {} });

    const registry = await loadSpecRegistry();
    expect(await loadSpecRegistry()).toBe(registry);
    expect(loadSpecRegistrySync()).toBe(registry);

    const byId = (id: string) => registry.find((r) => r.operationId === id)!;
    const full = byId('Full_Op');
    expect(full.scopes).toEqual(['scope.a', 'scope.b']);
    expect(full.serverUrl).toBe('https://op.example.com');
    expect(full.requestBodyRequired).toBe(true);
    expect(full.requestExample).toEqual({ ex: 1 });
    expect(full.requestVariants.map((v) => v.title)).toEqual(['Titled', 'DataTitle', undefined, undefined, undefined]);
    expect(full.requestVariants[0]?.example).toEqual({ v: 1 });
    expect(full.requestVariants[1]?.example).toEqual({ n: 2 });
    expect(full.hasBinaryResponse).toBe(true);

    expect(byId('Ex_Schema').requestExample).toBe('schemaEx');
    expect(byId('Ex_Examples').requestExample).toBe('exVal');
    expect(byId('Ex_None').requestExample).toBeUndefined();
    expect(byId('Ex_None').scopes).toEqual([]);
    expect(byId('Ex_None').serverUrl).toBe('https://spec.example.com');

    const shape = byId('Shape_Op');
    expect(shape.requestBodyPath).toEqual(['e', 'inner']);
    expect(shape.requestBodyAttributes[0]?.name).toBe('deep');
    expect(byId('Shape_None').requestBodyPath).toEqual([]);
    expect(byId('Shape_None').requestBodyAttributes).toEqual([]);

    for (const id of ['Bin_Pdf', 'Bin_Json_Schema', 'Bin_Byte', 'Bin_Nested', 'Bin_OneOf', 'Bin_Text', 'x']) {
      expect(byId(id).hasBinaryResponse).toBe(true);
    }
    expect(byId('Not_Bin').hasBinaryResponse).toBe(false);
    expect(registry.some((r) => r.path === '/noid')).toBe(false);
  });

  it('parses synchronously and picks wider/lexical shapes', () => {
    const dir = hooks.cacheDir;
    delete process.env.WD_CLI_TEST;
    writeSpecs(dir, { 'a.json': specA, 'b.json': specB });
    const registry = loadSpecRegistrySync();
    expect(loadSpecRegistrySync()).toBe(registry);
    expect(registry.length).toBeGreaterThan(10);
  });

  it('handles specs without a paths section and lookup by id', async () => {
    const dir = hooks.cacheDir;
    delete process.env.WD_CLI_TEST;
    writeSpecs(dir, { 'a.json': {}, 'b.json': { paths: { '/x': { get: { operationId: 'Only' } } } } });
    expect((await getSpecOperation('Only')).path).toBe('/x');
    await expect(getSpecOperation('Nope')).rejects.toThrow(/Unknown operationId 'Nope'/);
  });

  it('throws on duplicate operation ids (async and sync)', async () => {
    const dir = hooks.cacheDir;
    delete process.env.WD_CLI_TEST;
    const dup = { paths: { '/x': { get: { operationId: 'Dup' } } } };
    writeSpecs(dir, { 'a.json': dup, 'b.json': dup });
    await expect(loadSpecRegistry()).rejects.toThrow(/Duplicate OpenAPI operationId/);
    expect(() => loadSpecRegistrySync()).toThrow(/Duplicate OpenAPI operationId/);
  });
});

describe('spec directory resolution', () => {
  it('uses the downloaded cache dir when caching is enabled', async () => {
    delete process.env.WD_CLI_TEST;
    writeSpecs(hooks.cacheDir, { 'c.json': { paths: { '/c': { get: { operationId: 'From_Cache' } } } } });
    expect((await loadSpecRegistry()).map((r) => r.operationId)).toEqual(['From_Cache']);
    clearSpecRegistryCache();
    expect(loadSpecRegistrySync().map((r) => r.operationId)).toEqual(['From_Cache']);
  });

  it('skips the cache dir when bundled specs are forced', async () => {
    delete process.env.WD_CLI_TEST;
    process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS = '1';
    writeSpecs(hooks.cacheDir, { 'c.json': { paths: { '/c': { get: { operationId: 'From_Cache' } } } } });
    const ids = (await loadSpecRegistry()).map((r) => r.operationId);
    expect(ids).not.toContain('From_Cache');
    expect(ids.length).toBeGreaterThan(10);
  });

  it('falls back to bundled specs when the cache dir is missing, and handles blank argv[1]', async () => {
    delete process.env.WD_CLI_TEST;
    process.argv[1] = '';
    expect((await loadSpecRegistry()).length).toBeGreaterThan(10);
    clearSpecRegistryCache();
    process.argv[1] = path.join(tmp, 'bin', 'cli.js');
    expect(loadSpecRegistrySync().length).toBeGreaterThan(10);
  });

  it('throws when no candidate directory has specs (async and sync)', async () => {
    hooks.failReaddir = true;
    await expect(loadSpecRegistry()).rejects.toThrow(/Unable to locate local OpenAPI specs/);
    expect(() => loadSpecRegistrySync()).toThrow(/Unable to locate local OpenAPI specs/);
  });

  it('skips candidate paths that are files rather than directories', async () => {
    delete process.env.WD_CLI_TEST;
    fsReal.writeFileSync(hooks.cacheDir, 'not a dir');
    expect((await loadSpecRegistry()).length).toBeGreaterThan(10);
  });
});

describe('local OpenAPI spec registry', () => {
  it('loads bundled spec operations from the local specs directory', async () => {
    const registry = await loadSpecRegistry();

    expect(registry.length).toBeGreaterThan(50);
    expect(registry.some((operation) => operation.operationId === 'Get_User_Info')).toBe(true);
    expect(registry.some((operation) => operation.operationId === 'Create_Files_Folders_Share')).toBe(true);
  });

  it('returns detailed information for a known operationId', async () => {
    const operation = await getSpecOperation('Get_Collaboration_Info');

    expect(operation.method).toBe('GET');
    expect(operation.path).toBe('/api/v1/permissions/{permission_id}');
    expect(operation.parameters.some((parameter) => parameter.name === 'permission_id' && parameter.in === 'path')).toBe(true);
  });

  it('captures operation-level server overrides for download endpoints', async () => {
    const operation = await getSpecOperation('Download_Server_File');

    expect(operation.path).toBe('/v1/workdrive/download/{resource_id}');
    expect(operation.serverUrl).toBe('https://download.zoho.com');
  });

describe('environment-specific fallbacks', () => {
  const moduleDir = path.resolve(__dirname, '../../src/core/discovery');

  // Under vitest __dirname is always a non-empty string, so make the module see a blank one.
  function withBlankModuleDir(run: () => void): void {
    const originalTrim = String.prototype.trim;
    const spy = vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
      return String(this) === moduleDir ? '' : originalTrim.call(this);
    });
    try {
      run();
    } finally {
      spy.mockRestore();
      hooks.failFileUrl = false;
    }
  }

  it('falls back to import.meta.url when __dirname is blank', () => {
    withBlankModuleDir(() => {
      expect(loadSpecRegistrySync().length).toBeGreaterThan(0);
    });
  });

  it('ignores the module directory when it cannot be resolved at all', () => {
    hooks.failFileUrl = true;
    withBlankModuleDir(() => {
      expect(loadSpecRegistrySync().length).toBeGreaterThan(0);
    });
  });

  it('tolerates an operation whose id disappears after registration', () => {
    const dir = path.join(tmp, 'resources/openapi/workdrive-openapi-json-specs');
    writeSpecs(dir, { 'a.json': { paths: { '/x': { get: { operationId: 'Vanishing_Op', summary: 'plain' } } } } });
    const originalCwd = process.cwd();
    process.chdir(tmp);

    const realParse = JSON.parse;
    const parse = vi.spyOn(JSON, 'parse').mockImplementation((text: string, reviver?: (k: string, v: unknown) => unknown) => {
      const doc = realParse(text, reviver) as { paths?: Record<string, { get?: Record<string, unknown> }> };
      const get = doc.paths?.['/x']?.get;
      if (get) {
        let reads = 0;
        const { operationId, ...rest } = get;
        const patched = { ...rest };
        Object.defineProperty(patched, 'operationId', { enumerable: true, get: () => (++reads <= 4 ? operationId : undefined) });
        doc.paths!['/x']!.get = patched;
      }
      return doc;
    });
    try {
      const registry = loadSpecRegistrySync();
      expect(registry.map((r) => r.operationId)).toEqual(['Vanishing_Op']);
      expect(registry[0]!.hasBinaryResponse).toBe(false);
    } finally {
      parse.mockRestore();
      process.chdir(originalCwd);
    }
  });
});

  it('fails when the chosen spec directory turns out to have no JSON files (sync)', () => {
    // 1st readdirSync validates the candidate, 2nd one lists it for loading.
    hooks.emptySyncReaddirOnCall = 2;
    expect(() => loadSpecRegistrySync()).toThrow(/No OpenAPI spec JSON files found/);
  });

  it('fails when the chosen spec directory turns out to have no JSON files (async)', async () => {
    hooks.emptyAsyncReaddir = true;
    await expect(loadSpecRegistry()).rejects.toThrow(/No OpenAPI spec JSON files found/);
  });
});
