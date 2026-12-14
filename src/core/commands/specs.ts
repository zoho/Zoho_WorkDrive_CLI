import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CliError, ExitCode } from '../errors.js';
import {
  clearSpecRegistryCache
} from '../discovery/spec-registry.js';
import { writeJson, writeStatus } from '../output/formatter.js';
import { getConfigDir, getSpecsCacheDir, getSpecsCacheMetaPath } from '../../infra/config/paths.js';
import { type CommandEnvironment } from '../session.js';
import yauzl from 'yauzl';

export const DEFAULT_SPEC_CDN_BASE_URL =
  'https://www.zohowebstatic.com/sites/zweb/images/workdrive/apidocs/workdrive-openapi-json-specs.zip';

export interface SpecsUpdateOptions {
  dryRun?: boolean | undefined;
}

export interface SpecsCacheMeta {
  updatedAt: string;
  sourceUrl: string;
  files: string[];
  fileCount: number;
}

/** Map hashed CDN-style names (`..._spec-<hash>.json`) back to stable cache names. */
export function normalizeSpecCacheFileName(fileName: string): string {
  const base = path.basename(fileName);
  const hashed = base.match(/^(workdrive_openapi_.+_spec)-[a-f0-9]{16,}\.json$/i);
  if (hashed?.[1]) {
    return `${hashed[1]}.json`;
  }
  return base;
}

function openZipBuffer(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
      if (err) reject(err);
      else resolve(zipfile);
    });
  });
}

async function loadSpecsFromZip(baseUrl: string): Promise<Array<{ name: string; content: string }>> {
  const response = await fetch(baseUrl);

  if (!response.ok || !response.body) {
    throw new CliError(`Failed to download ${baseUrl} (HTTP ${response.status}).`, ExitCode.NetworkError);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const zipfile = await openZipBuffer(buffer);

  const files = new Map<string, { name: string; content: string }>();

  try {
    await new Promise<void>((resolve, reject) => {
      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (/\/$/.test(entry.fileName)) {
          zipfile.readEntry();
          return;
        }

        const fileName = path.basename(entry.fileName);

        if (fileName.startsWith('._') || !fileName.toLowerCase().endsWith('.json')) {
          zipfile.readEntry();
          return;
        }

        zipfile.openReadStream(entry, (err, readStream) => {
          if (err) {
            reject(err);
            return;
          }

          const chunks: Buffer[] = [];
          readStream.on('data', (chunk: Buffer) => chunks.push(chunk));
          readStream.on('end', () => {
            try {
              const content = Buffer.concat(chunks).toString('utf8');
              assertOpenApiDocument(fileName, content);
              const name = normalizeSpecCacheFileName(fileName);
              if (files.has(name)) {
                reject(new CliError(`Duplicate OpenAPI specs map to cache name '${name}'.`, ExitCode.UsageError));
                return;
              }
              files.set(name, { name, content });
            } catch (e) {
              reject(e);
              return;
            }
            zipfile.readEntry();
          });
          readStream.on('error', reject);
        });
      });

      zipfile.on('end', resolve);
      zipfile.on('error', reject);
    });
  } finally {
    zipfile.close();
  }

  if (files.size === 0) {
    throw new CliError(`No OpenAPI JSON files found in ${baseUrl}.`, ExitCode.ApiError);
  }
  const result = [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

function resolveCdnBaseUrl(): string {
  return DEFAULT_SPEC_CDN_BASE_URL.replace(/\/+$/, '');
}

function assertOpenApiDocument(fileName: string, raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError(`Downloaded file '${fileName}' is not valid JSON.`, ExitCode.ApiError);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError(`Downloaded file '${fileName}' is not an OpenAPI object.`, ExitCode.ApiError);
  }

  const document = parsed as { openapi?: unknown; paths?: unknown };
  if (typeof document.openapi !== 'string' && (!document.paths || typeof document.paths !== 'object')) {
    throw new CliError(
      `Downloaded file '${fileName}' does not look like an OpenAPI document (missing openapi/paths).`,
      ExitCode.ApiError
    );
  }
}

async function writeCacheAtomically(
  cacheDir: string,
  files: Array<{ name: string; content: string }>
): Promise<void> {
  const parent = path.dirname(cacheDir);
  await fs.mkdir(parent, { recursive: true });

  const stagingDir = path.join(parent, `.workdrive-openapi-json-specs.tmp-${process.pid}-${Date.now()}`);
  const backupDir = `${cacheDir}.bak-${process.pid}-${Date.now()}`;

  await fs.rm(stagingDir, { recursive: true, force: true });
  await fs.mkdir(stagingDir, { recursive: true });

  try {
    for (const file of files) {
      await fs.writeFile(path.join(stagingDir, file.name), file.content, 'utf8');
    }

    try {
      await fs.rename(cacheDir, backupDir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw error;
      }
    }

    await fs.rename(stagingDir, cacheDir);
    await fs.rm(backupDir, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

async function finalizeCacheUpdate(
  env: CommandEnvironment,
  cacheDir: string,
  sourceLabel: string,
  files: Array<{ name: string; content: string }>
): Promise<void> {
  await writeCacheAtomically(cacheDir, files);

  const configDir = getConfigDir();
  const meta: SpecsCacheMeta = {
    updatedAt: new Date().toISOString(),
    sourceUrl: sourceLabel,
    files: files.map((file) => file.name).sort(),
    fileCount: files.length
  };
  await fs.mkdir(path.dirname(getSpecsCacheMetaPath(configDir)), { recursive: true });
  await fs.writeFile(getSpecsCacheMetaPath(configDir), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  clearSpecRegistryCache();

  if (env.options.json) {
    writeJson({
      updated: true,
      cacheDir,
      ...meta,
      host: os.hostname()
    });
    return;
  }

  writeStatus(`Updated OpenAPI cache at ${cacheDir} (${files.length} file(s)).`);
  writeStatus('The next `workdrive` command will use the downloaded specs for generated commands.');
}

export async function specsUpdateCommand(
  env: CommandEnvironment,
  options: SpecsUpdateOptions = {}
): Promise<void> {
  const configDir = getConfigDir();
  const cacheDir = getSpecsCacheDir(configDir);
  const dryRun = Boolean(options.dryRun ?? env.options.dryRun);
  const baseUrl = resolveCdnBaseUrl();


  if (dryRun) {
    const payload = {
      dryRun: true,
      sourceUrl: baseUrl,
      cacheDir
    };

    if (env.options.json) {
      writeJson(payload);
      return;
    }
    writeStatus(`[dry-run] Would download and process ZIP ${baseUrl}`);

    return;
  }

  const downloaded = await loadSpecsFromZip(baseUrl);

  for (const file of downloaded) {
    writeStatus(`  loaded ${file.name}`);
  }

  await finalizeCacheUpdate(
    env,
    cacheDir,
    baseUrl,
    downloaded
  );
}