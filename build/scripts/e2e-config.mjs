import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_DC = 'us';
const DEFAULT_NPM = '/opt/homebrew/bin/npm';

export function getE2eConfig() {
  const configDir = process.env.WORKDRIVE_CONFIG_DIR || defaultConfigDir();
  const storedConfig = loadStoredConfig(configDir);
  const profile = process.env.WORKDRIVE_TEST_PROFILE
    || storedConfig?.defaultProfile
    || storedConfig?.profiles?.[0]?.name
    || 'default';
  const parentId = process.env.WORKDRIVE_TEST_PARENT_ID || '';
  const clientId = process.env.WORKDRIVE_TEST_CLIENT_ID || '';
  const clientSecret = process.env.WORKDRIVE_TEST_CLIENT_SECRET || '';
  const dc = process.env.WORKDRIVE_TEST_DC || DEFAULT_DC;
  const teamId = process.env.WORKDRIVE_TEST_TEAM_ID || process.env.WORKDRIVE_TEST_WORKSPACE_ID || '';

  return {
    profile,
    parentId,
    clientId,
    clientSecret,
    linkPassword: process.env.WORKDRIVE_TEST_LINK_PASSWORD || 'Wdcli#E2E2026!',
    dc,
    teamId,
    npmCommand: resolveNpmCommand(),
    nodeCommand: process.execPath,
    skipSearch: parseBooleanEnv(process.env.WORKDRIVE_E2E_SKIP_SEARCH, false),
    searchIndexWaitMs: parseNumberEnv(process.env.WORKDRIVE_E2E_SEARCH_WAIT_MS, 0),
    searchIndexPollMs: parseNumberEnv(process.env.WORKDRIVE_E2E_SEARCH_POLL_MS, 15000),
    searchIndexStrict: parseBooleanEnv(process.env.WORKDRIVE_E2E_SEARCH_STRICT, false),
    configDir,
    tmpRoot: path.join(process.cwd(), 'tmp-downloads')
  };
}

function loadStoredConfig(configDir) {
  try {
    const filePath = path.join(configDir, 'config.json');
    if (!fs.existsSync(filePath)) {
      return null;
    }

    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function defaultConfigDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'workdrive-cli');
  }

  return path.join(os.homedir(), '.config', 'workdrive-cli');
}

function resolveNpmCommand() {
  const fromEnv = process.env.WORKDRIVE_TEST_NPM;
  if (fromEnv) {
    return fromEnv;
  }

  if (process.platform === 'darwin' && fs.existsSync(DEFAULT_NPM)) {
    return DEFAULT_NPM;
  }

  return 'npm';
}

function parseNumberEnv(value, fallback) {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBooleanEnv(value, fallback) {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) {
    return false;
  }

  return fallback;
}
