import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const mocks = vi.hoisted(() => ({
  loginWithPkce: vi.fn(),
  writeJson: vi.fn(),
  writeStatus: vi.fn(),
  spawn: vi.fn(),
  rm: vi.fn()
}));

vi.mock('../../src/core/auth/oauth.js', () => ({ loginWithPkce: mocks.loginWithPkce }));
vi.mock('../../src/core/output/formatter.js', () => ({
  writeJson: mocks.writeJson,
  writeStatus: mocks.writeStatus
}));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs/promises', () => ({ default: { rm: mocks.rm } }));

import {
  loginCommand,
  logoutCommand,
  resolveLoginInputOptions,
  resolveLoginScopes,
  uninstallCommand
} from '../../src/core/commands/auth.js';
import { DEFAULT_SCOPES } from '../../src/core/auth/datacenter.js';
import type { CommandEnvironment } from '../../src/core/session.js';
import type { DataCenter } from '../../src/types/models.js';

type MockEnv = CommandEnvironment & {
  configStore: Record<string, Mock>;
  tokenStore: Record<string, Mock>;
};

function makeEnv(json = false, store: { config?: Record<string, unknown>; token?: Record<string, unknown> } = {}): MockEnv {
  return {
    options: { json },
    configDir: '/tmp/fake-config-dir',
    configStore: {
      getProfile: vi.fn(async () => undefined),
      upsertProfile: vi.fn(async () => undefined),
      removeProfile: vi.fn(async () => undefined),
      load: vi.fn(async () => ({ profiles: [] })),
      ...store.config
    },
    tokenStore: {
      load: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      ...store.token
    }
  } as unknown as MockEnv;
}

const tokenSet = {
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 123,
  tokenType: 'Bearer',
  scope: 's'
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loginWithPkce.mockResolvedValue({ ...tokenSet });
});

describe('resolveLoginInputOptions', () => {
  it('validates and defaults', async () => {
    await expect(resolveLoginInputOptions({})).rejects.toThrow('Profile name cannot be empty');
    await expect(resolveLoginInputOptions({ profile: '  ' })).rejects.toThrow('cannot be empty');
    expect(await resolveLoginInputOptions({ profile: ' p ' })).toEqual({
      profile: 'p', dc: 'us', scopes: undefined, addScopes: undefined, setDefault: undefined
    });
    expect(await resolveLoginInputOptions({ profile: 'p', dc: 'eu', scopes: 'a', addScopes: 'b', setDefault: true })).toEqual({
      profile: 'p', dc: 'eu', scopes: 'a', addScopes: 'b', setDefault: true
    });
  });
});

describe('loginCommand', () => {
  it('rejects empty profile', async () => {
    await expect(loginCommand(makeEnv(), { profile: ' ', dc: 'us' })).rejects.toThrow('cannot be empty');
  });

  it('rejects when already logged in', async () => {
    const env = makeEnv(false, {
      config: { getProfile: vi.fn(async () => ({ name: 'p', refreshTokenRef: 'wd:p', scopes: [] })) },
      token: {
        load: vi.fn(async () => JSON.stringify({
          accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer'
        }))
      }
    });
    await expect(loginCommand(env, { profile: 'p', dc: 'us' })).rejects.toThrow('already logged in');
  });

  it('treats an unexpired access-only token as logged in', async () => {
    const env = makeEnv(false, {
      config: { getProfile: vi.fn(async () => ({ name: 'p', refreshTokenRef: 'wd:p', scopes: [] })) },
      token: { load: vi.fn(async () => JSON.stringify({ accessToken: 'at', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' })) }
    });
    await expect(loginCommand(env, { profile: 'p', dc: 'us' })).rejects.toThrow('already logged in');
  });

  it.each([
    ['an expired access-only token', JSON.stringify({ accessToken: 'at', expiresAt: 1, tokenType: 'Bearer' })],
    ['a token without expiry or refresh token', '{}'],
    ['an unparseable token', 'not json']
  ])('allows logging in again over %s', async (_label, stored) => {
    const env = makeEnv(false, {
      config: { getProfile: vi.fn(async () => ({ name: 'p', refreshTokenRef: 'wd:p', scopes: [] })) },
      token: { load: vi.fn(async () => stored) }
    });
    await loginCommand(env, { profile: 'p', dc: 'us' });
    expect(mocks.loginWithPkce).toHaveBeenCalled();
  });

  it('allows existing profile without token and logs in (text output)', async () => {
    const env = makeEnv(false, {
      config: { getProfile: vi.fn(async () => ({ name: 'p', refreshTokenRef: 'wd:p', scopes: ['X.y'] })) }
    });
    await loginCommand(env, { profile: 'p', dc: 'us' });
    expect(mocks.loginWithPkce).toHaveBeenCalledWith(expect.objectContaining({
      scopes: expect.arrayContaining(['x.y', ...DEFAULT_SCOPES.map((scope) => scope.toLowerCase())])
    }));
    expect(env.tokenStore.save).toHaveBeenCalledWith('wd:p', JSON.stringify({
      accessToken: 'a', refreshToken: 'r', expiresAt: 123, tokenType: 'Bearer', scope: 's'
    }));
    expect(env.configStore.upsertProfile).toHaveBeenCalledWith(expect.objectContaining({ dc: 'us' }), false);
    expect(mocks.writeStatus).toHaveBeenCalledWith("Logged in successfully as profile 'p'.");
  });

  it('allows relogin with addScopes or setDefault when token exists; json output', async () => {
    const existing = { name: 'p', refreshTokenRef: 'wd:p', scopes: [] };
    const env = makeEnv(true, {
      config: { getProfile: vi.fn(async () => existing) },
      token: { load: vi.fn(async () => 'tok') }
    });
    await loginCommand(env, { profile: 'p', dc: 'us', addScopes: 'Extra.scope', setDefault: true });
    expect(env.configStore.upsertProfile).toHaveBeenCalledWith(expect.objectContaining({ scopes: expect.arrayContaining(['extra.scope']) }), true);
    expect(mocks.writeJson).toHaveBeenCalledWith(expect.objectContaining({ profile: 'p', loggedIn: true }));
  });

  it('setDefault only: updates default profile (json and text)', async () => {
    const existing = { name: 'p', refreshTokenRef: 'wd:p', scopes: [] };
    const env = makeEnv(true, {
      config: { getProfile: vi.fn(async () => existing) },
      token: { load: vi.fn(async () => 'tok') }
    });
    await loginCommand(env, { profile: 'p', dc: 'us', setDefault: true });
    expect(env.configStore.upsertProfile).toHaveBeenCalledWith(existing, true);
    expect(mocks.writeJson).toHaveBeenCalledWith({ profile: 'p', setDefault: true });

    const env2 = makeEnv(false, {
      config: { getProfile: vi.fn(async () => existing) },
      token: { load: vi.fn(async () => 'tok') }
    });
    await loginCommand(env2, { profile: 'p', dc: 'us', setDefault: true });
    expect(mocks.writeStatus).toHaveBeenCalledWith("Profile 'p' is now the default profile.");
    expect(mocks.loginWithPkce).not.toHaveBeenCalled();
  });

  it('setDefault with no existing profile proceeds with login', async () => {
    const env = makeEnv();
    await loginCommand(env, { profile: 'p', dc: 'us', setDefault: true });
    expect(env.configStore.upsertProfile).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('errors when no refresh token is returned', async () => {
    mocks.loginWithPkce.mockResolvedValue({ ...tokenSet, refreshToken: undefined });
    await expect(loginCommand(makeEnv(), { profile: 'p', dc: 'us' })).rejects.toThrow('did not include a refresh token');
  });

  it('uses token location for dc, falling back to options.dc', async () => {
    mocks.loginWithPkce.mockResolvedValue({ ...tokenSet, location: 'eu' });
    const env = makeEnv();
    await loginCommand(env, { profile: 'p', dc: 'us' });
    expect(env.configStore.upsertProfile).toHaveBeenCalledWith(expect.objectContaining({ dc: 'eu' }), false);

    mocks.loginWithPkce.mockResolvedValue({ ...tokenSet });
    const env2 = makeEnv();
    await loginCommand(env2, { profile: 'p', dc: 'in' });
    expect(env2.configStore.upsertProfile).toHaveBeenCalledWith(expect.objectContaining({ dc: 'in' }), false);

    const env3 = makeEnv();
    await loginCommand(env3, { profile: 'p', dc: undefined as unknown as DataCenter });
    expect(env3.configStore.upsertProfile).toHaveBeenCalledWith(expect.objectContaining({ dc: 'us' }), false);
  });

  it('errors when scopes resolve to empty', async () => {
    await expect(loginCommand(makeEnv(), { profile: 'p', dc: 'us', scopes: ' , ' })).rejects.toThrow('At least one OAuth scope');
  });
});

describe('resolveLoginScopes', () => {
  it('handles all combinations', () => {
    expect(() => resolveLoginScopes({ scopes: 'a', addScopes: 'b' })).toThrow('not both');
    expect(resolveLoginScopes({ scopes: 'a, b,,' })).toEqual(['a', 'b']);
    expect(() => resolveLoginScopes({ scopes: ',' })).toThrow('At least one');
    expect(() => resolveLoginScopes({ addScopes: ',' })).toThrow('At least one');
    expect(() => resolveLoginScopes({ addScopes: ' , ' })).toThrow('At least one');
    expect(resolveLoginScopes({})).toEqual(DEFAULT_SCOPES.map((scope) => scope.toLowerCase()));
    expect(resolveLoginScopes({ existingScopes: ['E'], addScopes: 'N,E' })).toEqual([
      ...new Set([...DEFAULT_SCOPES.map((scope) => scope.toLowerCase()), 'e', 'n'])
    ]);
    expect(resolveLoginScopes({ scopes: 'Workdrive.FiLes.ReaD,workdrive.files.read' })).toEqual(['workdrive.files.read']);
    expect(resolveLoginScopes({ addScopes: 'Workdrive.FiLes.ReaD' })).toEqual(
      DEFAULT_SCOPES.map((scope) => scope.toLowerCase())
    );
  });
});

describe('logoutCommand', () => {
  const profile = { name: 'p', refreshTokenRef: 'wd:p' };

  it('errors without a profile', async () => {
    await expect(logoutCommand(makeEnv(), {})).rejects.toThrow('No profile found to logout');
  });

  it('logs out, with and without deleting profile, json and text', async () => {
    const env = makeEnv(true, { config: { getProfile: vi.fn(async () => profile) } });
    await logoutCommand(env, { deleteProfile: true });
    expect(env.tokenStore.remove).toHaveBeenCalledWith('wd:p');
    expect(env.configStore.removeProfile).toHaveBeenCalledWith('p');
    expect(mocks.writeJson).toHaveBeenCalledWith({ profile: 'p', loggedOut: true, deletedProfile: true });

    const env2 = makeEnv(true, { config: { getProfile: vi.fn(async () => profile) } });
    await logoutCommand(env2, {});
    expect(env2.configStore.removeProfile).not.toHaveBeenCalled();
    expect(mocks.writeJson).toHaveBeenLastCalledWith({ profile: 'p', loggedOut: true, deletedProfile: false });

    const env3 = makeEnv(false, { config: { getProfile: vi.fn(async () => profile) } });
    await logoutCommand(env3, { deleteProfile: true });
    expect(mocks.writeStatus).toHaveBeenLastCalledWith("Logged out and deleted profile 'p'.");
    await logoutCommand(env3, {});
    expect(mocks.writeStatus).toHaveBeenLastCalledWith("Logged out profile 'p'.");
  });
});

describe('uninstallCommand', () => {
  const profiles = [{ name: 'a', refreshTokenRef: 'wd:a' }, { name: 'b', refreshTokenRef: 'wd:b' }];

  function fakeChild(behavior: (child: EventEmitter) => void): void {
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => behavior(child));
      return child;
    });
  }

  function envWithProfiles(json: boolean): MockEnv {
    return makeEnv(json, { config: { load: vi.fn(async () => ({ profiles })) } });
  }

  it('requires --yes', async () => {
    await expect(uninstallCommand(makeEnv(), { packageName: 'pkg' })).rejects.toThrow('Re-run with `--yes`');
    expect(mocks.rm).not.toHaveBeenCalled();
  });

  it('removes data and package (text, success) using sudo on non-windows', async () => {
    fakeChild((c) => c.emit('exit', 0));
    const env = envWithProfiles(false);
    await uninstallCommand(env, { yes: true, packageName: 'pkg' });
    expect(env.tokenStore.remove).toHaveBeenCalledTimes(2);
    expect(mocks.rm).toHaveBeenCalledWith('/tmp/fake-config-dir', { recursive: true, force: true });
    if (process.platform !== 'win32') {
      expect(mocks.spawn).toHaveBeenCalledWith('sudo', ['npm', 'uninstall', '-g', 'pkg'], { stdio: 'inherit' });
    }
    expect(mocks.writeStatus).toHaveBeenLastCalledWith("Removed the 'pkg' package globally via npm.");
  });

  it('json output, including null exit code mapped to 1', async () => {
    fakeChild((c) => c.emit('exit', null));
    await uninstallCommand(envWithProfiles(true), { yes: true, packageName: 'pkg' });
    expect(mocks.writeJson).toHaveBeenCalledWith(expect.objectContaining({
      uninstalled: true,
      profilesRemoved: ['a', 'b'],
      packageRemoved: false,
      packageRemovalExitCode: 1
    }));
  });

  it('throws when npm exits non-zero in text mode', async () => {
    fakeChild((c) => c.emit('exit', 2));
    await expect(uninstallCommand(envWithProfiles(false), { yes: true, packageName: 'pkg' })).rejects.toThrow('npm exited with code 2');
  });

  it('propagates spawn errors', async () => {
    fakeChild((c) => c.emit('error', new Error('spawn fail')));
    await expect(uninstallCommand(envWithProfiles(false), { yes: true, packageName: 'pkg' })).rejects.toThrow('spawn fail');
  });

  it('uses plain npm on win32', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      fakeChild((c) => c.emit('exit', 0));
      await uninstallCommand(envWithProfiles(false), { yes: true, packageName: 'pkg' });
      expect(mocks.spawn).toHaveBeenCalledWith('npm', ['uninstall', '-g', 'pkg'], { stdio: 'inherit' });
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  });
});

describe('resolveLoginScopes with no default scopes', () => {
  afterEach(() => {
    vi.doUnmock('../../src/core/auth/datacenter.js');
    vi.resetModules();
  });

  it('throws when nothing merges to a scope list', async () => {
    vi.resetModules();
    vi.doMock('../../src/core/auth/datacenter.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../src/core/auth/datacenter.js')>()),
      DEFAULT_SCOPES: []
    }));
    const mod = await import('../../src/core/commands/auth.js');
    expect(() => mod.resolveLoginScopes({})).toThrow('At least one OAuth scope is required.');
    expect(mod.resolveLoginScopes({ addScopes: 'X' })).toEqual(['x']);
  });
});

describe('loginCommand datacenter routing', () => {
  it('opens OAuth against the regional accounts host for the selected DC', async () => {
    const loginWithPkceMock = mocks.loginWithPkce;
    loginWithPkceMock.mockResolvedValue({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 3_600_000,
      tokenType: 'Bearer',
      location: 'jp'
    });

    const upsertProfile = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined);
    const env = {
      options: { json: false },
      configStore: {
        getProfile: vi.fn(async () => undefined),
        upsertProfile
      },
      tokenStore: { save }
    } as unknown as CommandEnvironment;

    await loginCommand(env, {
      profile: 'default',
      dc: 'jp'
    });

    expect(loginWithPkceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accountsBaseUrl: 'https://accounts.zoho.com'
      })
    );
    expect(upsertProfile).toHaveBeenCalledWith(
      expect.objectContaining({ dc: 'jp' }),
      false
    );
  });
});

describe('resolveLoginScopes', () => {
  it('merges the latest default scope bundle and add-scopes onto existing profile scopes', () => {
    const scopes = resolveLoginScopes({
      existingScopes: ['WorkDrive.files.READ', 'WorkDrive.links.READ'],
      addScopes: 'WorkDrive.team.READ,ZohoSearch.securesearch.READ'
    });

    expect(scopes).toContain('workdrive.files.read');
    expect(scopes).toContain('workdrive.links.read');
    expect(scopes).toContain('workdrive.team.read');
    expect(scopes).toContain('zohosearch.securesearch.read');
    expect(scopes).toContain('zohofiles.files.read');
  });

  it('rejects using scopes and add-scopes together', () => {
    expect(() =>
      resolveLoginScopes({
        scopes: 'WorkDrive.files.READ',
        addScopes: 'WorkDrive.team.READ'
      })
    ).toThrow('Use either --scopes or --add-scopes');
  });
});

describe('resolveLoginInputOptions', () => {
  it('resolves options with profile and dc', async () => {
    const options = await resolveLoginInputOptions({
      profile: 'myprofile',
      dc: 'eu'
    });

    expect(options).toMatchObject({
      profile: 'myprofile',
      dc: 'eu'
    });
  });

  it('defaults dc to us when not provided', async () => {
    const options = await resolveLoginInputOptions({ profile: 'default' });
    expect(options.dc).toBe('us');
  });

  it('rejects empty profile name', async () => {
    await expect(
      resolveLoginInputOptions({ profile: '' })
    ).rejects.toThrow('Profile name cannot be empty.');
  });
});
