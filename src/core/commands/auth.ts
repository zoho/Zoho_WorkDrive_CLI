import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { DEFAULT_SCOPES, parseDataCenter, resolveEndpoints } from '../auth/datacenter.js';
import { CLIENT_ID } from '../auth/config.js';
import { loginWithPkce } from '../auth/oauth.js';
import { CliError, ExitCode } from '../errors.js';
import { writeJson, writeStatus } from '../output/formatter.js';
import { type CommandEnvironment } from '../session.js';

export interface LoginOptions {
  profile: string;
  dc: 'us' | 'eu' | 'in' | 'au' | 'jp' | 'ca' | 'sa';
  scopes?: string | undefined;
  addScopes?: string | undefined;
  setDefault?: boolean | undefined;
}

export interface LoginInputOptions {
  profile?: string | undefined;
  dc?: LoginOptions['dc'] | undefined;
  scopes?: string | undefined;
  addScopes?: string | undefined;
  setDefault?: boolean | undefined;
}

export interface LoginPromptAdapter {
  isInteractive: boolean;
  promptText(message: string): Promise<string>;
  promptSecret(message: string): Promise<string>;
  writeHint?(message: string): void;
}

export interface LogoutOptions {
  profile?: string;
  deleteProfile?: boolean;
}

export interface UninstallOptions {
  yes?: boolean;
  packageName: string;
}

export async function resolveLoginInputOptions(
  options: LoginInputOptions
): Promise<LoginOptions> {
  const profileName = options.profile?.trim();
  if (!profileName) {
    throw new CliError('Profile name cannot be empty.', ExitCode.UsageError);
  }

  return {
    profile: profileName,
    dc: options.dc ?? 'us',
    scopes: options.scopes,
    addScopes: options.addScopes,
    setDefault: options.setDefault
  };
}

export async function loginCommand(env: CommandEnvironment, options: LoginOptions): Promise<void> {
  const profileName = options.profile.trim();
  if (!profileName) {
    throw new CliError('Profile name cannot be empty.', ExitCode.UsageError);
  }

  const existingProfile = await env.configStore.getProfile(profileName);
  if (existingProfile) {
    const existingToken = await env.tokenStore.load(existingProfile.refreshTokenRef);
    if (existingToken && isTokenUsable(existingToken) && !options.addScopes && !options.setDefault) {
      throw new CliError(
        `Profile '${profileName}' is already logged in.\n` +
        `Use the existing account or log in with a different account by deleting the current profile first:\n` +
        `Run  workdrive logout --profile ${profileName} --delete-profile\n` +
        `Then try again.`,
        ExitCode.UsageError
      );
    }
  }

  if (options.setDefault && !options.addScopes && !options.scopes && existingProfile) {
    await env.configStore.upsertProfile(existingProfile, true);
    if (env.options.json) {
      writeJson({ profile: profileName, setDefault: true });
      return;
    }
    writeStatus(`Profile '${profileName}' is now the default profile.`);
    return;
  }

  const scopes = resolveLoginScopes({
    scopes: options.scopes,
    addScopes: options.addScopes,
    existingScopes: existingProfile?.scopes
  });

  const endpoints = resolveEndpoints('us');
  writeStatus(`Opening browser for Zoho OAuth login...`);
  const tokenSet = await loginWithPkce({
    clientId: CLIENT_ID,
    scopes,
    accountsBaseUrl: endpoints.accountsBaseUrl
  });

  const dc = tokenSet.location
    ? parseDataCenter(tokenSet.location)
    : parseDataCenter(options.dc ?? 'us');

  const refreshTokenRef = `wd:${profileName}`;
  if (!tokenSet.refreshToken) {
    throw new CliError(
      [
        'Zoho OAuth response did not include a refresh token.',
        'Ensure access_type=offline consent is enabled, and retry after revoking old app consent in Zoho Accounts.'
      ].join(' '),
      ExitCode.AuthError
    );
  }

  await env.configStore.upsertProfile(
    {
      name: profileName,
      dc,
      scopes,
      refreshTokenRef
    },
    Boolean(options.setDefault)
  );

  await env.tokenStore.save(
    refreshTokenRef,
    JSON.stringify({
      accessToken: tokenSet.accessToken,
      refreshToken: tokenSet.refreshToken,
      expiresAt: tokenSet.expiresAt,
      tokenType: tokenSet.tokenType,
      scope: tokenSet.scope
    })
  );

  if (env.options.json) {
    writeJson({
      profile: profileName,
      dc,
      scopes,
      loggedIn: true
    });
    return;
  }

  writeStatus(`Logged in successfully as profile '${profileName}'.`);
}

// An access-only token (no refresh token) that has expired cannot be renewed, so
// the profile should be treated as logged out and allowed to log in again.
function isTokenUsable(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as { refreshToken?: string; expiresAt?: number };
    return Boolean(parsed.refreshToken) || (parsed.expiresAt ?? 0) > Date.now();
  } catch {
    return false;
  }
}

export function resolveLoginScopes(options: {
  scopes?: string | undefined;
  addScopes?: string | undefined;
  existingScopes?: string[] | undefined;
}): string[] {
  if (options.scopes && options.addScopes) {
    throw new CliError('Use either --scopes or --add-scopes, not both together.', ExitCode.UsageError);
  }

  if (options.scopes) {
    const parsed = parseScopes(options.scopes);
    if (parsed.length === 0) {
      throw new CliError('At least one OAuth scope is required.', ExitCode.UsageError);
    }

    return parsed;
  }

  const additions = options.addScopes ? parseScopes(options.addScopes) : [];
  if (options.addScopes !== undefined && additions.length === 0) {
    throw new CliError('At least one OAuth scope is required.', ExitCode.UsageError);
  }
  const merged = Array.from(new Set([
    ...DEFAULT_SCOPES.map((scope) => scope.toLowerCase()),
    ...(options.existingScopes ?? []).map((scope) => scope.toLowerCase()),
    ...additions
  ]));

  if (merged.length === 0) {
    throw new CliError('At least one OAuth scope is required.', ExitCode.UsageError);
  }

  return merged;
}

function parseScopes(value: string): string[] {
  return Array.from(new Set(
    value
      .split(',')
      .map((scope) => scope.trim().toLowerCase())
      .filter(Boolean)
  ));
}

export async function logoutCommand(env: CommandEnvironment, options: LogoutOptions): Promise<void> {
  const profile = await env.configStore.getProfile(options.profile);
  if (!profile) {
    throw new CliError(
      'No profile found to logout. Re-run with `--profile <name>` for a configured profile, or use `workdrive login --help` to create one.',
      ExitCode.UsageError
    );
  }

  await env.tokenStore.remove(profile.refreshTokenRef);

  if (options.deleteProfile) {
    await env.configStore.removeProfile(profile.name);
  }

  if (env.options.json) {
    writeJson({ profile: profile.name, loggedOut: true, deletedProfile: Boolean(options.deleteProfile) });
    return;
  }

  writeStatus(
    options.deleteProfile
      ? `Logged out and deleted profile '${profile.name}'.`
      : `Logged out profile '${profile.name}'.`
  );
}



export async function uninstallCommand(env: CommandEnvironment, options: UninstallOptions): Promise<void> {
  if (!options.yes) {
    throw new CliError(
      'This permanently deletes every saved profile and OAuth token for this CLI on this machine, and removes the npm package globally. Re-run with `--yes` to confirm.',
      ExitCode.UsageError
    );
  }

  const config = await env.configStore.load();

  for (const profile of config.profiles) {
    await env.tokenStore.remove(profile.refreshTokenRef);
  }

  await fs.rm(env.configDir, { recursive: true, force: true });

  writeStatus(`Removed ${config.profiles.length} profile(s) and deleted all local WorkDrive CLI data from ${env.configDir}.`);

  const exitCode = await removeNpmPackage(options.packageName);

  if (env.options.json) {
    writeJson({
      uninstalled: true,
      profilesRemoved: config.profiles.map((profile) => profile.name),
      configDir: env.configDir,
      packageRemoved: exitCode === 0,
      packageRemovalExitCode: exitCode
    });
    return;
  }

  if (exitCode === 0) {
    writeStatus(`Removed the '${options.packageName}' package globally via npm.`);
  } else {
    throw new CliError(
      `Failed to remove the '${options.packageName}' package globally (npm exited with code ${exitCode}). Local credentials were already deleted; you may need to run \`npm uninstall -g ${options.packageName}\` yourself.`,
      ExitCode.ApiError
    );
  }
}

function removeNpmPackage(packageName: string): Promise<number> {
  const useSudo = process.platform !== 'win32';
  const command = useSudo ? 'sudo' : 'npm';
  const args = useSudo ? ['npm', 'uninstall', '-g', packageName] : ['uninstall', '-g', packageName];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

