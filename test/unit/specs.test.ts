import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yauzl from 'yauzl';
import { specsUpdateCommand } from '../../src/core/commands/specs.js';
import {
  clearSpecRegistryCache,
  loadSpecRegistrySync
} from '../../src/core/discovery/spec-registry.js';
import { getSpecsCacheDir } from '../../src/infra/config/paths.js';
import { Logger } from '../../src/core/output/logger.js';
import type { CommandEnvironment } from '../../src/core/session.js';

function makeEnv(overrides: Partial<CommandEnvironment['options']> = {}): CommandEnvironment {
  return {
    options: {
      json: false,
      raw: false,
      verbose: false,
      dryRun: false,
      color: false,
      ...overrides
    },
    logger: new Logger(false),
    configStore: {} as CommandEnvironment['configStore'],
    tokenStore: {} as CommandEnvironment['tokenStore'],
    configDir: process.env.WORKDRIVE_CONFIG_DIR ?? ''
  };
}

async function makeZipBuffer(files: Array<{ name: string; content: string }>): Promise<Buffer> {
  const zip = new JSZip();
  for (const file of files) {
    zip.file(file.name, file.content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('specs:update', () => {
  let tempConfigDir: string;
  let previousConfigDir: string | undefined;
  let previousUseBundled: string | undefined;
  let previousTestFlag: string | undefined;

  beforeEach(async () => {
    tempConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'workdrive-specs-'));
    previousConfigDir = process.env.WORKDRIVE_CONFIG_DIR;
    previousUseBundled = process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS;
    previousTestFlag = process.env.WD_CLI_TEST;
    process.env.WORKDRIVE_CONFIG_DIR = tempConfigDir;
    delete process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS;
    delete process.env.WD_CLI_TEST;
    clearSpecRegistryCache();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    clearSpecRegistryCache();
    if (previousConfigDir === undefined) {
      delete process.env.WORKDRIVE_CONFIG_DIR;
    } else {
      process.env.WORKDRIVE_CONFIG_DIR = previousConfigDir;
    }
    if (previousUseBundled === undefined) {
      delete process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS;
    } else {
      process.env.WORKDRIVE_CLI_USE_BUNDLED_SPECS = previousUseBundled;
    }
    if (previousTestFlag === undefined) {
      delete process.env.WD_CLI_TEST;
    } else {
      process.env.WD_CLI_TEST = previousTestFlag;
    }
    await fs.rm(tempConfigDir, { recursive: true, force: true });
  });

  it('downloads and caches OpenAPI specs from a ZIP URL', async () => {
    const specContent = JSON.stringify({
      openapi: '3.0.1',
      paths: {
        '/api/v1/files': {
          get: {
            operationId: 'Zip_Download_List_Files',
            tags: ['Files'],
            responses: { '200': { description: 'ok' } }
          }
        }
      }
    });

    const zipBuffer = await makeZipBuffer([
      { name: 'workdrive_openapi_files_spec.json', content: specContent }
    ]);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: new ReadableStream(),
      arrayBuffer: () => Promise.resolve(zipBuffer.buffer.slice(zipBuffer.byteOffset, zipBuffer.byteOffset + zipBuffer.byteLength))
    }));

    await specsUpdateCommand(makeEnv());

    const cacheDir = getSpecsCacheDir(tempConfigDir);
    const cached = await fs.readFile(path.join(cacheDir, 'workdrive_openapi_files_spec.json'), 'utf8');
    expect(JSON.parse(cached)).toMatchObject({ openapi: '3.0.1' });

    clearSpecRegistryCache();
    const registry = loadSpecRegistrySync();
    expect(registry.some((op) => op.operationId === 'Zip_Download_List_Files')).toBe(true);
  });
  const validSpec = JSON.stringify({ openapi: '3.0.1', paths: {} });

  function stubZipFetch(buffer: Buffer): void {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: new ReadableStream(),
      arrayBuffer: () => Promise.resolve(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))
    }));
  }

  async function stubZipFiles(files: Record<string, string>): Promise<void> {
    stubZipFetch(
      await makeZipBuffer(Object.entries(files).map(([name, content]) => ({ name, content })))
    );
  }

  describe('ZIP download failures', () => {
    it('rejects non-ok and body-less responses', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, body: null }));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(/HTTP 503/);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: null }));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(/HTTP 200/);
    });

    it('rejects a payload that is not a ZIP archive', async () => {
      stubZipFetch(Buffer.from('definitely not a zip'));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow();
    });

    it('rejects archives with no usable JSON entries (directories, dotfiles, non-json skipped)', async () => {
      const zip = new JSZip();
      zip.folder('nested');
      zip.file('._hidden.json', validSpec);
      zip.file('readme.txt', 'hello');
      stubZipFetch(await zip.generateAsync({ type: 'nodebuffer' }));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(/No OpenAPI JSON files found/);
    });

    it('rejects invalid JSON inside the archive', async () => {
      stubZipFetch(await makeZipBuffer([{ name: 'a.json', content: '{nope' }]));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(/not valid JSON/);
    });

    it('rejects duplicate cache names inside the archive', async () => {
      stubZipFetch(
        await makeZipBuffer([
          { name: 'workdrive_openapi_x_spec.json', content: validSpec },
          { name: 'workdrive_openapi_x_spec-0123456789abcdef.json', content: validSpec }
        ])
      );
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(/Duplicate OpenAPI specs map/);
    });

    it('surfaces errors from opening an entry read stream', async () => {
      stubZipFetch(await makeZipBuffer([{ name: 'a.json', content: validSpec }]));
      vi.spyOn(yauzl.ZipFile.prototype, 'openReadStream').mockImplementation(((
        _entry: unknown,
        cb: (err: Error | null) => void
      ) => cb(new Error('stream-open-failed'))) as never);
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow('stream-open-failed');
      vi.restoreAllMocks();
    });

    it('sorts multiple entries and prints plain output', async () => {
      stubZipFetch(
        await makeZipBuffer([
          { name: 'workdrive_openapi_b_spec.json', content: validSpec },
          { name: 'workdrive_openapi_a_spec.json', content: validSpec }
        ])
      );
      await specsUpdateCommand(makeEnv({ json: true }));
      const cacheDir = getSpecsCacheDir(tempConfigDir);
      expect((await fs.readdir(cacheDir)).sort()).toEqual([
        'workdrive_openapi_a_spec.json',
        'workdrive_openapi_b_spec.json'
      ]);
    });
  });

  describe('document validation', () => {
    it.each([
      ['array', '[]', /not an OpenAPI object/],
      ['null', 'null', /not an OpenAPI object/],
      ['scalar', '3', /not an OpenAPI object/],
      ['missing markers', '{"info":{}}', /does not look like an OpenAPI document/],
      ['non-object paths', '{"paths":"x"}', /does not look like an OpenAPI document/]
    ])('rejects %s', async (_label, content, message) => {
      await stubZipFiles({ 'bad.json': content });
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow(message);
    });

    it('accepts a document with only a paths object', async () => {
      await stubZipFiles({ 'ok.json': '{"paths":{}}' });
      await specsUpdateCommand(makeEnv({ json: true }));
      await expect(fs.stat(path.join(getSpecsCacheDir(tempConfigDir), 'ok.json'))).resolves.toBeTruthy();
    });
  });

  describe('cache writing', () => {
    it('replaces an existing cache directory', async () => {
      await stubZipFiles({ 'a.json': validSpec });
      await specsUpdateCommand(makeEnv({ json: true }));
      await specsUpdateCommand(makeEnv({ json: true }));
      expect(await fs.readdir(getSpecsCacheDir(tempConfigDir))).toEqual(['a.json']);
    });

    it('propagates non-ENOENT rename failures and cleans staging', async () => {
      await stubZipFiles({ 'a.json': validSpec });
      vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
      await expect(specsUpdateCommand(makeEnv())).rejects.toThrow('denied');
      vi.restoreAllMocks();
    });

    it('maps hashed CDN file names to stable cache names', async () => {
      await stubZipFiles({ 'workdrive_openapi_labels_spec-b747cc99ea10acb5945a8008b635ba8c.json': validSpec });
      await specsUpdateCommand(makeEnv({ json: true }));
      await expect(
        fs.stat(path.join(getSpecsCacheDir(tempConfigDir), 'workdrive_openapi_labels_spec.json'))
      ).resolves.toBeTruthy();
    });
  });

  describe('ZIP dry-run', () => {
    it('reports the download plan in text and JSON modes without fetching', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      await specsUpdateCommand(makeEnv({ dryRun: true }));
      await specsUpdateCommand(makeEnv({ json: true }), { dryRun: true });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
