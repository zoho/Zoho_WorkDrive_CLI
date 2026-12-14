import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CliError } from '../../src/core/errors.js';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  httpArgs: [] as unknown[][],
  tokenStore: { load: vi.fn(), save: vi.fn(), remove: vi.fn() },
  createTokenStore: vi.fn()
}));

vi.mock('../../src/core/auth/oauth.js', () => ({ refreshAccessToken: mocks.refresh }));
vi.mock('../../src/core/client/http-client.js', () => ({
  HttpClient: vi.fn(function (...args: unknown[]) { mocks.httpArgs.push(args); })
}));
vi.mock('../../src/core/client/workdrive-client.js', () => ({
  WorkDriveClient: vi.fn(function () { return { fake: true }; })
}));
vi.mock('../../src/infra/config/token-store.js', () => ({ createTokenStore: mocks.createTokenStore }));

import { createEnvironment, requireProfileSession, type CommandEnvironment } from '../../src/core/session.js';

const profile = { name: 'p', dc: 'us', scopes: [], refreshTokenRef: 'wd:p' };
const goodToken = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer', scope: 's', ...over });

function makeEnv(over: Partial<CommandEnvironment['options']> = {}, prof: unknown = profile): CommandEnvironment {
  return {
    options: { json: false, raw: false, verbose: false, color: true, dryRun: false, ...over },
    logger: { debug: vi.fn() } as never,
    configStore: { getProfile: vi.fn(async () => prof ?? undefined) } as never,
    tokenStore: mocks.tokenStore as never,
    configDir: '/x'
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.httpArgs.length = 0;
  mocks.createTokenStore.mockResolvedValue(mocks.tokenStore);
});

describe('createEnvironment', () => {
  it('maps options with defaults', async () => {
    vi.stubEnv('WORKDRIVE_CONFIG_DIR', '/tmp/wd-cov-session');
    const env = await createEnvironment({} as never);
    expect(env.options).toEqual({ profile: undefined, json: false, raw: false, verbose: false, color: true, dryRun: false });
    expect(env.configDir).toBe('/tmp/wd-cov-session');
    const env2 = await createEnvironment({ profile: 'q', json: false, compact: true, raw: true, verbose: true, color: false, dryRun: true } as never);
    expect(env2.options).toEqual({ profile: 'q', json: true, raw: true, verbose: true, color: false, dryRun: true });
    const env3 = await createEnvironment({ json: true } as never);
    expect(env3.options.json).toBe(true);
    vi.unstubAllEnvs();
  });
});

describe('requireProfileSession', () => {
  it('errors when no profile (default and named)', async () => {
    await expect(requireProfileSession(makeEnv({}, null))).rejects.toThrow(/No profile configured/);
    await expect(requireProfileSession(makeEnv({ profile: 'zz' }, null))).rejects.toThrow(/No profile named 'zz'/);
  });

  it('errors when no token', async () => {
    mocks.tokenStore.load.mockResolvedValue(undefined);
    await expect(requireProfileSession(makeEnv())).rejects.toBeInstanceOf(CliError);
  });

  it('errors on invalid token JSON and missing fields', async () => {
    mocks.tokenStore.load.mockResolvedValue('{bad');
    await expect(requireProfileSession(makeEnv())).rejects.toThrow(/format is invalid/);
    for (const k of ['accessToken', 'expiresAt', 'tokenType']) {
      mocks.tokenStore.load.mockResolvedValue(goodToken({ [k]: '' }));
      await expect(requireProfileSession(makeEnv())).rejects.toThrow(/Stored token is invalid/);
    }
  });

  it('returns cached access token when fresh, refreshes when forced or expired', async () => {
    mocks.tokenStore.load.mockResolvedValue(goodToken());
    const env = makeEnv();
    const session = await requireProfileSession(env);
    expect(session.profile).toBe(profile);
    const tokens = mocks.httpArgs[0]![1] as { getAccessToken(f?: boolean): Promise<string> };
    expect(await tokens.getAccessToken()).toBe('at');
    expect(mocks.refresh).not.toHaveBeenCalled();

    const next = { accessToken: 'new', refreshToken: 'rt2', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' };
    mocks.refresh.mockResolvedValue(next);
    expect(await tokens.getAccessToken(true)).toBe('new');
    expect(mocks.tokenStore.save).toHaveBeenCalledWith('wd:p', JSON.stringify(next));
    expect(await tokens.getAccessToken()).toBe('new');
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    await session.saveTokenSet({ ...next, expiresAt: 1 });
    expect(await tokens.getAccessToken()).toBe('new');
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(env.logger.debug).toHaveBeenCalled();
  });

  describe('access-only tokens (no refresh token)', () => {
    const accessOnly = (over: Record<string, unknown> = {}) => goodToken({ refreshToken: undefined, ...over });

    it('returns the access token while it is still valid', async () => {
      mocks.tokenStore.load.mockResolvedValue(accessOnly());
      await requireProfileSession(makeEnv());
      const tokens = mocks.httpArgs[0]![1] as { getAccessToken(f?: boolean): Promise<string> };
      expect(await tokens.getAccessToken()).toBe('at');
      expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it('throws a session-expired error once the token has expired', async () => {
      mocks.tokenStore.load.mockResolvedValue(accessOnly({ expiresAt: Date.now() - 1000 }));
      await requireProfileSession(makeEnv());
      const tokens = mocks.httpArgs[0]![1] as { getAccessToken(f?: boolean): Promise<string> };
      await expect(tokens.getAccessToken()).rejects.toThrow(/Session expired for profile 'p'/);
    });

    it('throws a session-expired error when a refresh is forced', async () => {
      mocks.tokenStore.load.mockResolvedValue(accessOnly());
      await requireProfileSession(makeEnv());
      const tokens = mocks.httpArgs[0]![1] as { getAccessToken(f?: boolean): Promise<string> };
      await expect(tokens.getAccessToken(true)).rejects.toThrow(CliError);
      expect(mocks.refresh).not.toHaveBeenCalled();
    });
  });

  it('works without optional scope', async () => {
    mocks.tokenStore.load.mockResolvedValue(goodToken({ scope: undefined }));
    const s = await requireProfileSession(makeEnv());
    expect(s.tokenSet.scope).toBeUndefined();
  });
});
