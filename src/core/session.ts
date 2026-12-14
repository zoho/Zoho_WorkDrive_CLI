import { CliError, ExitCode } from './errors.js';
import { resolveEndpoints } from './auth/datacenter.js';
import { refreshAccessToken } from './auth/oauth.js';
import { CLIENT_ID } from './auth/config.js';
import { HttpClient } from './client/http-client.js';
import { WorkDriveClient } from './client/workdrive-client.js';
import { Logger } from './output/logger.js';
import { ConfigStore } from '../infra/config/config-store.js';
import { createTokenStore, type TokenStore } from '../infra/config/token-store.js';
import { getConfigDir } from '../infra/config/paths.js';
import { type OAuthTokenSet, type RuntimeOptions, type WorkDriveProfile } from '../types/models.js';

const TOKEN_REFRESH_WINDOW_MS = 60_000;

export interface CommandEnvironment {
  options: {
    profile?: string | undefined;
    json: boolean;
    raw: boolean;
    verbose: boolean;
    color: boolean;
    dryRun: boolean;
  };
  logger: Logger;
  configStore: ConfigStore;
  tokenStore: TokenStore;
  configDir: string;
}

export interface ProfileSession {
  profile: WorkDriveProfile;
  client: WorkDriveClient;
  tokenSet: OAuthTokenSet;
  saveTokenSet(tokenSet: OAuthTokenSet): Promise<void>;
}

export async function createEnvironment(options: RuntimeOptions): Promise<CommandEnvironment> {
  const configDir = getConfigDir();
  const logger = new Logger(Boolean(options.verbose));
  return {
    options: {
      profile: options.profile,
      json: Boolean(options.compact ?? options.json),
      raw: Boolean(options.raw),
      verbose: Boolean(options.verbose),
      color: options.color ?? true,
      dryRun: Boolean(options.dryRun)
    },
    logger,
    configStore: new ConfigStore(configDir),
    tokenStore: await createTokenStore(configDir),
    configDir
  };
}

export async function requireProfileSession(env: CommandEnvironment): Promise<ProfileSession> {
  const profile = await env.configStore.getProfile(env.options.profile);
  if (!profile) {
    const requested = env.options.profile;
    const message = requested
      ? `No profile named '${requested}'. Run \`workdrive login --profile ${requested}\` to create it.`
      : 'No profile configured. Run `workdrive login --help` to set up your first profile.';
    throw new CliError(message, ExitCode.AuthError);
  }

  const tokenRaw = await env.tokenStore.load(profile.refreshTokenRef);
  if (!tokenRaw) {
    throw new CliError(
      `No saved token for profile '${profile.name}'. Run \`workdrive login --profile ${profile.name}\` to re-authenticate.`,
      ExitCode.AuthError
    );
  }

  let tokenSet = parseTokenSet(tokenRaw);
  const endpoints = resolveEndpoints(profile.dc);

  const saveTokenSet = async (nextTokenSet: OAuthTokenSet): Promise<void> => {
    tokenSet = nextTokenSet;
    await env.tokenStore.save(profile.refreshTokenRef, JSON.stringify(nextTokenSet));
  };

  const tokens = {
    getAccessToken: async (forceRefresh = false): Promise<string> => {
      if (!tokenSet.refreshToken) {
        if (tokenSet.expiresAt <= Date.now()) {
          throw sessionExpiredError(profile.name);
        }
        if (forceRefresh) {
          throw sessionExpiredError(profile.name);
        }
        return tokenSet.accessToken;
      }

      const shouldRefresh = forceRefresh || tokenSet.expiresAt <= Date.now() + TOKEN_REFRESH_WINDOW_MS;
      if (!shouldRefresh) {
        return tokenSet.accessToken;
      }

      env.logger.debug(`Refreshing OAuth access token for profile '${profile.name}'`);
      const refreshed = await refreshAccessToken({
        clientId: CLIENT_ID,
        refreshToken: tokenSet.refreshToken,
        accountsBaseUrl: endpoints.accountsBaseUrl
      });

      await saveTokenSet(refreshed);
      return refreshed.accessToken;
    }
  };

  const client = new WorkDriveClient(new HttpClient(endpoints.apiBaseUrl, tokens, env.logger), {});

  return {
    profile,
    client,
    tokenSet,
    saveTokenSet
  };
}

function sessionExpiredError(profileName: string): CliError {
  return new CliError(
    `Session expired for profile '${profileName}' (secure credential store unavailable, so no refresh token is saved). ` +
    `Run \`workdrive login --profile ${profileName}\` to log in again.`,
    ExitCode.AuthError
  );
}

export function parseTokenSet(raw: string): OAuthTokenSet {
  let parsed: Partial<OAuthTokenSet>;
  try {
    parsed = JSON.parse(raw) as Partial<OAuthTokenSet>;
  } catch (error) {
    throw new CliError('Stored token format is invalid. Please run `workdrive login` again.', ExitCode.AuthError, error);
  }
  if (
    !parsed.accessToken ||
    !parsed.expiresAt ||
    !parsed.tokenType
  ) {
    throw new CliError('Stored token is invalid. Please run `workdrive login` again.', ExitCode.AuthError);
  }

  return {
    accessToken: parsed.accessToken,
    refreshToken: parsed.refreshToken ?? '',
    expiresAt: parsed.expiresAt,
    tokenType: parsed.tokenType,
    scope: parsed.scope
  };
}
