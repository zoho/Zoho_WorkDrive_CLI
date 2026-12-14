import http from 'node:http';
import { spawn } from 'node:child_process';
import { URL } from 'node:url';
import { CliError, ExitCode } from '../errors.js';
import { createPkcePayload } from './pkce.js';
import { CALLBACK_HOST, CALLBACK_PORT } from './config.js';
import { assertAllowedZohoUrl, parseDataCenter, resolveEndpoints } from './datacenter.js';

interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string | undefined;
  expires_in: number;
  token_type: string;
  scope?: string | undefined;
}

export interface LoginInput {
  clientId: string;
  scopes: string[];
  accountsBaseUrl: string;
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  tokenType: string;
  scope?: string | undefined;
  location?: string | undefined;
}

export interface RefreshInput {
  clientId: string;
  refreshToken: string;
  accountsBaseUrl: string;
}

const CALLBACK_TIMEOUT_MS = 180_000;
const REDIRECT_URI = `http://${CALLBACK_HOST}:${CALLBACK_PORT}/callback`;

export async function loginWithPkce(input: LoginInput): Promise<LoginResult> {
  const pkce = createPkcePayload();
  const { code, redirectUri, location } = await waitForOAuthCode(input, pkce.state, pkce.challenge);

  const accountsBaseUrl = location
    ? resolveAccountsBaseUrlFromLocation(location, input.accountsBaseUrl)
    : input.accountsBaseUrl;

  const response = await exchangeAuthCode({
    ...input,
    accountsBaseUrl,
    code,
    redirectUri,
    verifier: pkce.verifier
  });

  return {
    accessToken: response.access_token,
    refreshToken: response.refresh_token ?? '',
    expiresAt: Date.now() + response.expires_in * 1000,
    tokenType: response.token_type,
    scope: response.scope,
    location
  };
}

function resolveAccountsBaseUrlFromLocation(location: string, fallback: string): string {
  try {
    return resolveEndpoints(parseDataCenter(location)).accountsBaseUrl;
  } catch {
    return fallback;
  }
}

export async function refreshAccessToken(input: RefreshInput): Promise<LoginResult> {
  const url = assertAllowedZohoUrl(`${input.accountsBaseUrl}/oauth/v2/token`).toString();
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: input.clientId,
    refresh_token: input.refreshToken
  });

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (!res.ok) {
    throw new CliError(`Token refresh failed (${res.status})`, ExitCode.AuthError);
  }

  const payload = (await res.json()) as OAuthTokenResponse;
  return {
    accessToken: payload.access_token,
    refreshToken: input.refreshToken,
    expiresAt: Date.now() + payload.expires_in * 1000,
    tokenType: payload.token_type,
    scope: payload.scope
  };
}

async function waitForOAuthCode(input: LoginInput, state: string, challenge: string): Promise<{ code: string; redirectUri: string; location: string | undefined }> {
  return new Promise((resolve, reject) => {
    let authUrlForError = '';
    const server = http.createServer((req, res) => {
      try {
        if (!req.url) {
          throw new CliError('Missing callback URL', ExitCode.AuthError);
        }

        const callbackUrl = new URL(req.url, `http://${CALLBACK_HOST}`);
        const code = callbackUrl.searchParams.get('code');
        const callbackState = callbackUrl.searchParams.get('state');
        const location = callbackUrl.searchParams.get('location') ?? undefined;

        if (!code || callbackState !== state) {
          res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
          res.end(buildOAuthCallbackPage({
            title: 'Authentication failed',
            eyebrow: 'WorkDrive CLI',
            message: 'The login callback could not be validated.',
            detail: 'Return to the terminal, retry the login command, and complete the browser consent flow again.',
            tone: 'error'
          }));
          throw new CliError('OAuth callback validation failed', ExitCode.AuthError);
        }

        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(buildOAuthCallbackPage({
          title: 'Authentication successful',
          eyebrow: 'Zoho WorkDrive CLI',
          message: 'Login is complete. You can return to the terminal and continue using the CLI.',
          detail: 'This browser tab is no longer needed once the terminal finishes the login flow.',
          tone: 'success'
        }));

        cleanup();
        resolve({ code, redirectUri: REDIRECT_URI, location });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    const timeout = setTimeout(() => {
      cleanup();
      const message = authUrlForError
        ? [
            'Timed out waiting for OAuth callback.',
            'If the browser did not open the Zoho consent page correctly, copy the URL printed below into the same machine and browser session, then retry login.',
            `OAuth URL: ${authUrlForError}`
          ].join(' ')
        : 'Timed out waiting for OAuth callback';
      reject(new CliError(message, ExitCode.AuthError));
    }, CALLBACK_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timeout);
      server.close();
    };

    server.listen(CALLBACK_PORT, CALLBACK_HOST, async () => {
      try {
        const redirectUri = REDIRECT_URI;
        const authUrl = new URL(`${input.accountsBaseUrl}/oauth/v2/auth`);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');
        authUrl.searchParams.set('client_id', input.clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('scope', input.scopes.join(','));
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');

        authUrlForError = authUrl.toString();
        await openInBrowser(authUrlForError);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    server.on('error', (error) => {
      cleanup();
      reject(error);
    });
  });
}

async function openInBrowser(url: string): Promise<void> {
  const command = buildBrowserLaunchCommand(url);

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command.cmd, command.args, {
        stdio: 'ignore',
        detached: true
      });

      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  } catch {
    process.stderr.write(`Open this URL in your browser to continue login:\n${url}\n`);
  }
}

export function buildBrowserLaunchCommand(
  url: string,
  platform: NodeJS.Platform = process.platform
): { cmd: string; args: string[] } {
  if (platform === 'darwin') {
    return { cmd: 'open', args: [url] };
  }

  if (platform === 'win32') {
    // Avoid cmd.exe parsing entirely on Windows. OAuth URLs contain '&' query
    // separators, and shell quoting around `start` is fragile across machines.
    // rundll32 delegates the URL to the default browser directly.
    return { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  }

  return { cmd: 'xdg-open', args: [url] };
}

interface ExchangeAuthCodeInput extends LoginInput {
  code: string;
  redirectUri: string;
  verifier: string;
}

async function exchangeAuthCode(input: ExchangeAuthCodeInput): Promise<OAuthTokenResponse> {
  const tokenUrl = assertAllowedZohoUrl(`${input.accountsBaseUrl}/oauth/v2/token`).toString();
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (!res.ok) {
    throw new CliError(`OAuth token exchange failed (${res.status})`, ExitCode.AuthError);
  }

  return (await res.json()) as OAuthTokenResponse;
}

interface OAuthCallbackPageInput {
  title: string;
  eyebrow: string;
  message: string;
  detail: string;
  tone: 'success' | 'error';
}

export function buildOAuthCallbackPage(input: OAuthCallbackPageInput): string {
  const accent = input.tone === 'success' ? '#32d74b' : '#ff453a';
  const secondary = input.tone === 'success' ? '#8ef0a7' : '#ff9f99';
  const buttonLabel = input.tone === 'success' ? 'Close this tab' : 'Close and retry';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(input.title)}</title>
    <style>
      :root {
        color-scheme: dark;
        --bg: #0a0a0a;
        --panel: #111111;
        --panel-top: #1b1b1b;
        --text: #f5f5f5;
        --muted: #b7b7b7;
        --border: #2e2e2e;
        --accent: ${accent};
        --secondary: ${secondary};
        --shadow: rgba(0, 0, 0, 0.45);
      }

      * { box-sizing: border-box; }

      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        background:
          radial-gradient(circle at top, rgba(255, 255, 255, 0.06), transparent 28%),
          linear-gradient(180deg, #181818 0%, var(--bg) 100%);
        color: var(--text);
        font-family: ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace;
      }

      .terminal {
        width: min(760px, 100%);
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 18px;
        overflow: hidden;
        box-shadow: 0 28px 80px var(--shadow);
      }

      .terminal-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        background: linear-gradient(180deg, #2a2a2a 0%, var(--panel-top) 100%);
        border-bottom: 1px solid var(--border);
      }

      .traffic-lights {
        display: flex;
        gap: 8px;
      }

      .light {
        width: 12px;
        height: 12px;
        border-radius: 50%;
      }

      .light.red { background: #ff5f57; }
      .light.yellow { background: #febc2e; }
      .light.green { background: #28c840; }

      .terminal-title {
        color: #d2d2d2;
        font-size: 13px;
        letter-spacing: 0.02em;
      }

      .terminal-body {
        padding: 28px 30px 30px;
      }

      .eyebrow {
        margin-bottom: 14px;
        color: var(--secondary);
        font-size: 13px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }

      h1 {
        margin: 0 0 16px;
        color: var(--text);
        font-size: clamp(24px, 4vw, 34px);
        line-height: 1.3;
        font-weight: 700;
      }

      p {
        margin: 0;
        font-size: 17px;
        line-height: 1.6;
        color: var(--muted);
      }

      .detail {
        margin-top: 16px;
      }

      .terminal-note {
        margin-top: 24px;
        padding: 18px 20px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 12px;
        background: #050505;
        color: var(--text);
        font-size: 15px;
        line-height: 1.7;
      }

      .prompt {
        color: var(--accent);
      }

      .caret {
        display: inline-block;
        width: 10px;
        height: 20px;
        margin-left: 6px;
        vertical-align: -4px;
        background: var(--accent);
        animation: blink 1s steps(1, end) infinite;
      }

      .actions {
        display: flex;
        gap: 12px;
        padding: 0 30px 30px;
      }

      button {
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 10px;
        padding: 12px 16px;
        background: #1d1d1d;
        color: var(--text);
        font: 600 14px/1.1 ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace;
        cursor: pointer;
      }

      button:hover {
        background: #262626;
      }

      @keyframes blink {
        0%, 49% { opacity: 1; }
        50%, 100% { opacity: 0; }
      }
    </style>
  </head>
  <body>
    <main class="terminal">
      <div class="terminal-bar">
        <div class="traffic-lights" aria-hidden="true">
          <span class="light red"></span>
          <span class="light yellow"></span>
          <span class="light green"></span>
        </div>
        <div class="terminal-title">workdrive login</div>
        <div></div>
      </div>
      <div class="terminal-body">
        <div class="eyebrow">${escapeHtml(input.eyebrow)}</div>
        <h1>${escapeHtml(input.title)}</h1>
        <p>${escapeHtml(input.message)}</p>
        <p class="detail">${escapeHtml(input.detail)}</p>
        <div class="terminal-note">
          <span class="prompt">workdrive@login</span>:~$ authentication complete<br>
          Back in the terminal, the workdrive command will finish automatically.<span class="caret" aria-hidden="true"></span>
        </div>
      </div>
      <div class="actions">
        <button type="button" onclick="window.close()"> ${escapeHtml(buttonLabel)} </button>
      </div>
    </main>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
