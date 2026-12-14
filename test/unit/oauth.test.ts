import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (req: { url?: string }, res: { writeHead: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }) => void;

const state = vi.hoisted(() => ({
  handler: undefined as unknown,
  listenCb: undefined as undefined | (() => Promise<void>),
  server: undefined as unknown,
  spawnMode: 'spawn' as 'spawn' | 'error',
  spawnCalls: [] as unknown[][]
}));

vi.mock('node:http', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const createServer = (handler: unknown) => {
    state.handler = handler;
    const server = new EE() as EventEmitter & { listen: unknown; close: unknown };
    server.listen = vi.fn((_port: number, _host: string, cb: () => Promise<void>) => {
      state.listenCb = cb;
    });
    server.close = vi.fn();
    state.server = server;
    return server;
  };
  return { default: { createServer }, createServer };
});

vi.mock('node:child_process', async () => {
  const { EventEmitter: EE } = await import('node:events');
  const spawn = (...args: unknown[]) => {
    state.spawnCalls.push(args);
    const child = new EE() as EventEmitter & { unref: unknown };
    child.unref = vi.fn();
    queueMicrotask(() => {
      if (state.spawnMode === 'error') {
        child.emit('error', new Error('no browser'));
      } else {
        child.emit('spawn');
      }
    });
    return child;
  };
  return { spawn, default: { spawn } };
});

vi.mock('../../src/core/auth/pkce.js', () => ({
  createPkcePayload: () => ({ verifier: 'ver', challenge: 'chal', state: 'st' })
}));

import { ExitCode } from '../../src/core/errors.js';
import { loginWithPkce, refreshAccessToken, buildBrowserLaunchCommand, buildOAuthCallbackPage } from '../../src/core/auth/oauth.js';

const input = { clientId: 'cid', scopes: ['a', 'b'], accountsBaseUrl: 'https://accounts.zoho.com' };

function makeRes() {
  return { writeHead: vi.fn(), end: vi.fn() };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

async function startBrowser() {
  await flush();
  await state.listenCb!();
}

function callHandler(req: { url?: string }) {
  const res = makeRes();
  (state.handler as Handler)(req, res);
  return res;
}

describe('oauth', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    state.spawnMode = 'spawn';
    state.spawnCalls = [];
    state.listenCb = undefined;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('completes login with a data-center location and refresh token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', refresh_token: 'rt', expires_in: 10, token_type: 'Bearer', scope: 's' })
    });
    const promise = loginWithPkce(input);
    await startBrowser();
    expect(state.spawnCalls).toHaveLength(1);
    const res = callHandler({ url: '/callback?code=abc&state=st&location=eu' });
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    const result = await promise;
    expect(result.accessToken).toBe('at');
    expect(result.refreshToken).toBe('rt');
    expect(result.location).toBe('eu');
    expect(fetchMock.mock.calls[0]![0]).toBe('https://accounts.zoho.eu/oauth/v2/token');
  });

  it('falls back to input accounts URL on unknown location', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 10, token_type: 'Bearer' })
    });
    const promise = loginWithPkce(input);
    await startBrowser();
    callHandler({ url: '/callback?code=abc&state=st&location=zz' });
    const result = await promise;
    expect(result.refreshToken).toBe('');
    expect(fetchMock.mock.calls[0]![0]).toBe('https://accounts.zoho.com/oauth/v2/token');
  });

  it('uses input accounts URL when no location is returned', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 10, token_type: 'Bearer' })
    });
    const promise = loginWithPkce(input);
    await startBrowser();
    callHandler({ url: '/callback?code=abc&state=st' });
    const result = await promise;
    expect(result.location).toBeUndefined();
    expect(fetchMock.mock.calls[0]![0]).toBe('https://accounts.zoho.com/oauth/v2/token');
  });

  it('rejects when token exchange fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    const promise = loginWithPkce(input);
    const assertion = expect(promise).rejects.toThrow('OAuth token exchange failed (400)');
    await startBrowser();
    callHandler({ url: '/callback?code=abc&state=st' });
    await assertion;
  });

  it('rejects on missing callback url', async () => {
    const promise = loginWithPkce(input);
    const assertion = expect(promise).rejects.toThrow('Missing callback URL');
    await flush();
    callHandler({});
    await assertion;
  });

  it('rejects on missing code or state mismatch', async () => {
    const p1 = loginWithPkce(input);
    const a1 = expect(p1).rejects.toThrow('OAuth callback validation failed');
    await flush();
    const res = callHandler({ url: '/callback?state=st' });
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
    await a1;

    const p2 = loginWithPkce(input);
    const a2 = expect(p2).rejects.toThrow('OAuth callback validation failed');
    await flush();
    callHandler({ url: '/callback?code=x&state=bad' });
    await a2;
  });

  it('prints URL to stderr when the browser cannot be spawned', async () => {
    state.spawnMode = 'error';
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 1, token_type: 'Bearer' })
    });
    const promise = loginWithPkce(input);
    await startBrowser();
    expect(write).toHaveBeenCalledWith(expect.stringContaining('Open this URL in your browser'));
    callHandler({ url: '/callback?code=abc&state=st' });
    await promise;
  });

  it('rejects if building the auth URL fails', async () => {
    const promise = loginWithPkce({ ...input, scopes: undefined as unknown as string[] });
    const assertion = expect(promise).rejects.toThrow();
    await startBrowser();
    await assertion;
  });

  it('rejects on server error', async () => {
    const promise = loginWithPkce(input);
    const assertion = expect(promise).rejects.toThrow('boom');
    await flush();
    (state.server as EventEmitter).emit('error', new Error('boom'));
    await assertion;
  });

  it('times out with the OAuth URL included once the browser step ran', async () => {
    vi.useFakeTimers();
    const promise = loginWithPkce(input);
    const assertion = expect(promise).rejects.toThrow(/Timed out waiting for OAuth callback\..*OAuth URL: /);
    await startBrowser();
    await vi.advanceTimersByTimeAsync(180_001);
    await assertion;
  });

  it('times out with a short message when no auth URL was produced', async () => {
    vi.useFakeTimers();
    const promise = loginWithPkce(input);
    const assertion = expect(promise).rejects.toThrow(/^Timed out waiting for OAuth callback$/);
    await vi.advanceTimersByTimeAsync(180_001);
    await assertion;
  });

  describe('refreshAccessToken', () => {
    it('returns refreshed tokens', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({ access_token: 'new', expires_in: 5, token_type: 'Bearer', scope: 'x' })
      });
      const result = await refreshAccessToken({ clientId: 'c', refreshToken: 'r', accountsBaseUrl: 'https://accounts.zoho.com' });
      expect(result.accessToken).toBe('new');
      expect(result.refreshToken).toBe('r');
    });

    it('refuses to send the refresh token to a non-Zoho accounts host', async () => {
      await expect(
        refreshAccessToken({ clientId: 'c', refreshToken: 'r', accountsBaseUrl: 'https://evil.com' })
      ).rejects.toMatchObject({ exitCode: ExitCode.UsageError });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('throws on failure', async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 500 });
      await expect(
        refreshAccessToken({ clientId: 'c', refreshToken: 'r', accountsBaseUrl: 'https://accounts.zoho.com' })
      ).rejects.toThrow('Token refresh failed (500)');
    });
  });

  describe('buildBrowserLaunchCommand', () => {
    it('covers all platforms', () => {
      expect(buildBrowserLaunchCommand('u', 'darwin').cmd).toBe('open');
      expect(buildBrowserLaunchCommand('u', 'win32').cmd).toBe('rundll32.exe');
      expect(buildBrowserLaunchCommand('u', 'linux').cmd).toBe('xdg-open');
      expect(buildBrowserLaunchCommand('u').cmd).toBeTruthy();
    });
  });
});

describe('buildOAuthCallbackPage', () => {
  it('renders a success page with terminal guidance', () => {
    const html = buildOAuthCallbackPage({
      title: 'Authentication successful',
      eyebrow: 'Zoho WorkDrive CLI',
      message: 'Login is complete.',
      detail: 'Return to the terminal.',
      tone: 'success'
    });

    expect(html).toContain('Authentication successful');
    expect(html).toContain('Zoho WorkDrive CLI');
    expect(html).toContain('Back in the terminal, the workdrive command will finish automatically.');
    expect(html).toContain('Close this tab');
  });

  it('escapes user-visible content', () => {
    const html = buildOAuthCallbackPage({
      title: '<done>',
      eyebrow: '"eyebrow"',
      message: 'a & b',
      detail: "it's safe",
      tone: 'error'
    });

    expect(html).toContain('&lt;done&gt;');
    expect(html).toContain('&quot;eyebrow&quot;');
    expect(html).toContain('a &amp; b');
    expect(html).toContain('it&#39;s safe');
  });

  it('uses rundll32 on Windows so OAuth URLs are passed without cmd shell parsing', () => {
    const command = buildBrowserLaunchCommand(
      'https://accounts.example.test/oauth/v2/auth?client_id=abc&scope=A,B&state=xyz',
      'win32'
    );

    expect(command).toEqual({
      cmd: 'rundll32.exe',
      args: [
        'url.dll,FileProtocolHandler',
        'https://accounts.example.test/oauth/v2/auth?client_id=abc&scope=A,B&state=xyz'
      ]
    });
  });
});
