import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-cov-tok-'));
  vi.resetModules();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.doUnmock('keytar');
  await fs.rm(dir, { recursive: true, force: true });
});

async function load(keytarFactory?: () => unknown) {
  if (keytarFactory) {
    vi.doMock('keytar', keytarFactory as never);
  }
  return import('../../src/infra/config/token-store.js');
}

function fakeKeytar() {
  return {
    getPassword: vi.fn(async () => null as string | null),
    setPassword: vi.fn(async () => undefined),
    deletePassword: vi.fn(async () => true)
  };
}

describe('encrypted file store (keytar disabled)', () => {
  it.each(['1', 'TRUE', ' yes ', 'on'])('round-trips with disable=%s', async (v) => {
    vi.stubEnv('WORKDRIVE_CLI_DISABLE_KEYTAR', v);
    const { createTokenStore } = await load();
    const s = await createTokenStore(dir);
    expect(await s.load('r')).toBeUndefined();
    await s.save('r', 'secret');
    await s.save('r2', 'secret2');
    expect(await s.load('r')).toBe('secret');
    expect(await s.load('missing')).toBeUndefined();
    await s.remove('r');
    expect(await s.load('r')).toBeUndefined();
    expect(await s.load('r2')).toBe('secret2');
  });
});

describe('keytar paths', () => {
  it('unset env and keytar import failure -> file store', async () => {
    vi.stubEnv('WORKDIVE_X', '');
    delete process.env.WORKDRIVE_CLI_DISABLE_KEYTAR;
    const { createTokenStore } = await load(() => { throw new Error('no native'); });
    const s = await createTokenStore(dir);
    await s.save('a', 'b');
    expect(await s.load('a')).toBe('b');
  });

  it('disable env set to falsy-ish value does not disable', async () => {
    vi.stubEnv('WORKDRIVE_CLI_DISABLE_KEYTAR', 'no');
    const k = fakeKeytar();
    const { createTokenStore } = await load(() => ({ default: k }));
    const s = await createTokenStore(dir);
    await s.save('a', 'b');
    expect(k.setPassword).toHaveBeenCalled();
  });

  it('keytar missing methods -> file store', async () => {
    vi.stubEnv('WORKDRIVE_CLI_DISABLE_KEYTAR', '0');
    const { createTokenStore } = await load(() => ({ default: { getPassword: vi.fn() } }));
    const s = await createTokenStore(dir);
    await s.save('a', 'b');
    expect(await s.load('a')).toBe('b');
    await expect(fs.stat(path.join(dir, 'tokens.enc.json'))).resolves.toBeTruthy();
  });

  it('uses named exports when no default', async () => {
    const k = fakeKeytar();
    k.getPassword.mockResolvedValue('tok');
    const { createTokenStore } = await load(() => ({ default: undefined, ...k }));
    const s = await createTokenStore(dir);
    expect(await s.load('a')).toBe('tok');
    await s.remove('a');
    expect(k.deletePassword).toHaveBeenCalled();
  });

  it('fallback store: primary ok, primary empty -> file, primary throws', async () => {
    const k = fakeKeytar();
    const { createTokenStore } = await load(() => ({ default: k }));
    const s = await createTokenStore(dir);

    await s.save('a', 'v');
    expect(k.setPassword).toHaveBeenCalled();

    // primary returns null -> falls back to (empty) file store
    expect(await s.load('a')).toBeUndefined();

    // primary save throws -> saved in file store
    k.setPassword.mockRejectedValueOnce(new Error('x'));
    await s.save('b', 'fileval');
    // primary load throws -> file store
    k.getPassword.mockRejectedValueOnce(new Error('x'));
    expect(await s.load('b')).toBe('fileval');
    // primary returns token
    k.getPassword.mockResolvedValueOnce('kt');
    expect(await s.load('b')).toBe('kt');

    // remove: one rejects, ok
    k.deletePassword.mockRejectedValueOnce(new Error('x'));
    await expect(s.remove('b')).resolves.toBeUndefined();

    // remove: both reject
    k.deletePassword.mockRejectedValueOnce(new Error('primary-fail'));
    await fs.writeFile(path.join(dir, 'tokens.enc.json'), '{bad json');
    await expect(s.remove('b')).rejects.toThrow('primary-fail');
  });
});

describe('credential store fallback', () => {
  afterEach(() => {
    delete process.env.WORKDRIVE_CLI_DISABLE_KEYTAR;
  });

  it('falls back to encrypted file storage when keytar operations fail for tokens', async () => {
    const { createTokenStore } = await load(() => ({
      default: {
        getPassword: vi.fn(async () => {
          throw new Error('keytar get failure');
        }),
        setPassword: vi.fn(async () => {
          throw new Error('keytar set failure');
        }),
        deletePassword: vi.fn(async () => {
          throw new Error('keytar delete failure');
        })
      }
    }));
    const store = await createTokenStore(dir);

    await store.save('wd:test', 'token-value');
    await expect(store.load('wd:test')).resolves.toBe('token-value');

    const tokenFile = await fs.readFile(path.join(dir, 'tokens.enc.json'), 'utf8');
    expect(tokenFile).toContain('wd:test');
  });

  describe('file fallback never persists the refresh token', () => {
    async function roundTrip(value: string): Promise<string | undefined> {
      vi.stubEnv('WORKDRIVE_CLI_DISABLE_KEYTAR', '1');
      const { createTokenStore } = await load();
      const store = await createTokenStore(dir);
      await store.save('wd:t', value);
      return store.load('wd:t');
    }

    it('strips refreshToken from token-set JSON', async () => {
      const stored = await roundTrip(JSON.stringify({ accessToken: 'a', refreshToken: 'r', tokenType: 'Bearer' }));
      expect(JSON.parse(stored!)).toEqual({ accessToken: 'a', tokenType: 'Bearer' });
    });

    it.each(['null', '42', '{"accessToken":"a"}'])('stores %s unchanged', async (value) => {
      expect(await roundTrip(value)).toBe(value);
    });
  });
});
