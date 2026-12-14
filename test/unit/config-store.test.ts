import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../../src/infra/config/config-store.js';
import type { WorkDriveProfile } from '../../src/types/models.js';

const tempDir = path.join(os.tmpdir(), `workdrive-cli-config-test-${Date.now()}`);

describe('ConfigStore', () => {
  beforeEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('upserts and resolves default profile', async () => {
    const store = new ConfigStore(tempDir);
    await store.upsertProfile(
      {
        name: 'default',
        dc: 'us',
        scopes: ['WorkDrive.files.READ'],
        refreshTokenRef: 'wd:default'
      },
      true
    );

    const profile = await store.getProfile();
    expect(profile?.name).toBe('default');
  });

  it('drops legacy endpoint override fields when loading config', async () => {
    const store = new ConfigStore(tempDir);
    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'config.json'),
      JSON.stringify({
        defaultProfile: 'default',
        profiles: [
          {
            name: 'default',
            dc: 'us',
            clientId: 'client-id',
            scopes: ['WorkDrive.files.READ'],
            refreshTokenRef: 'wd:default',
            apiBaseUrl: 'https://attacker.example/api',
            accountsBaseUrl: 'https://attacker.example/accounts'
          }
        ]
      }, null, 2)
    );

    const profile = await store.getProfile();
    expect(profile).toBeDefined();
    expect(profile).not.toHaveProperty('apiBaseUrl');
    expect(profile).not.toHaveProperty('accountsBaseUrl');
  });
});

describe('ConfigStore profile management', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-cfg-'));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const prof = (name: string): WorkDriveProfile => ({ name, dc: 'us', scopes: [], refreshTokenRef: `wd:${name}` });

  it('load empty, upsert, default selection, get, remove', async () => {
    const store = new ConfigStore(path.join(dir, 'sub'));
    expect(await store.load()).toEqual({ profiles: [] });
    expect(await store.getProfile()).toBeUndefined();

    await store.upsertProfile(prof('a'));
    await store.upsertProfile(prof('b'));
    expect((await store.load()).defaultProfile).toBe('a');
    await store.upsertProfile(prof('b'), true);
    expect((await store.load()).defaultProfile).toBe('b');
    expect((await store.getProfile())?.name).toBe('b');
    expect((await store.getProfile('a'))?.name).toBe('a');
    expect(await store.getProfile('zzz')).toBeUndefined();

    await store.removeProfile('a');
    expect((await store.load()).defaultProfile).toBe('b');
    await store.removeProfile('b');
    expect(await store.load()).toEqual({ profiles: [] });
  });

  it('getProfile falls back to first profile when no default', async () => {
    const store = new ConfigStore(dir);
    await store.save({ profiles: [prof('first')] });
    expect((await store.getProfile())?.name).toBe('first');
  });
});
