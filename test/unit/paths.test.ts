import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getConfigDir,
  getConfigFilePath,
  getEncryptionKeyPath,
  getSpecsCacheDir,
  getSpecsCacheMetaPath,
  getTokenFilePath
} from '../../src/infra/config/paths.js';

let dir: string;
beforeEach(() => {
  dir = path.join(os.tmpdir(), 'wd-paths-test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('paths', () => {
  it('uses env override', () => {
    vi.stubEnv('WORKDRIVE_CONFIG_DIR', dir);
    expect(getConfigDir()).toBe(dir);
    expect(getSpecsCacheDir()).toBe(path.join(dir, 'specs', 'workdrive-openapi-json-specs'));
    expect(getSpecsCacheMetaPath()).toBe(path.join(dir, 'specs', 'meta.json'));
  });

  it('falls back to home on posix', () => {
    vi.stubEnv('WORKDRIVE_CONFIG_DIR', '');
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    vi.spyOn(os, 'homedir').mockReturnValue(dir);
    expect(getConfigDir()).toBe(path.join(dir, '.config', 'workdrive-cli'));
  });

  it('uses APPDATA or homedir on win32', () => {
    vi.stubEnv('WORKDRIVE_CONFIG_DIR', '');
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.spyOn(os, 'homedir').mockReturnValue(dir);
    vi.stubEnv('APPDATA', path.join(dir, 'ad'));
    expect(getConfigDir()).toBe(path.join(dir, 'ad', 'workdrive-cli'));
    vi.stubEnv('APPDATA', undefined as unknown as string);
    delete process.env.APPDATA;
    expect(getConfigDir()).toBe(path.join(dir, 'AppData', 'Roaming', 'workdrive-cli'));
  });

  it('file paths', () => {
    expect(getConfigFilePath('/a')).toBe(path.join('/a', 'config.json'));
    expect(getTokenFilePath('/a')).toBe(path.join('/a', 'tokens.enc.json'));
    expect(getEncryptionKeyPath('/a')).toBe(path.join('/a', 'tokens.key'));
  });
});

