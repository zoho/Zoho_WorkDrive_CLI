import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveStoredClientSecret, resolveStoredTokenSet } from './e2e-auth-helpers.mjs';
import { getE2eConfig } from './e2e-config.mjs';
import { createSummaryRunner } from './test-summary.mjs';

const config = getE2eConfig();
const CLI = [config.nodeCommand, 'dist/cli/index.cjs'];
const summary = createSummaryRunner();
const REQUIRED_SCOPES = [
  'WorkDrive.files.CREATE',
  'WorkDrive.files.READ',
  'WorkDrive.files.UPDATE',
  'WorkDrive.files.DELETE',
  'ZohoFiles.files.READ',
  'WorkDrive.comments.CREATE',
  'WorkDrive.comments.READ',
  'WorkDrive.comments.UPDATE',
  'WorkDrive.comments.DELETE',
  'WorkDrive.files.sharing.CREATE',
  'WorkDrive.files.sharing.READ',
  'WorkDrive.files.sharing.DELETE',
  'WorkDrive.links.CREATE',
  'WorkDrive.links.READ',
  'WorkDrive.links.UPDATE',
  'WorkDrive.links.DELETE'
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    env: process.env,
    ...options
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(buildCommandFailure(command, args, result));
  }

  return result;
}

function runCli(args, options = {}) {
  return run(CLI[0], [CLI[1], ...args], options);
}

function runProfiledCli(args, options = {}) {
  return runCli(['--profile', config.profile, ...args], options);
}

function readStdout(result) {
  return result.stdout.trim();
}

function parseJsonFromStdout(stdout) {
  return JSON.parse(stdout.trim());
}

function loadConfig() {
  const configPath = path.join(config.configDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    return null;
  }

  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function getProfile() {
  const loaded = loadConfig();
  if (!loaded || !Array.isArray(loaded.profiles)) {
    return null;
  }

  return loaded.profiles.find((profile) => profile.name === config.profile) ?? null;
}

function hasUsableSession() {
  const result = runProfiledCli(['--compact', 'users:get'], { allowFailure: true });
  return result.status === 0;
}

function ensureLogin() {
  if (hasUsableSession()) {
    return;
  }

  const existingProfile = getProfile();
  const clientId = config.clientId || existingProfile?.clientId;
  const teamId = config.teamId || existingProfile?.workspaceId;
  const dc = config.dc || existingProfile?.dc || 'us';
  const clientSecret = resolveStoredClientSecret(config.configDir, existingProfile, config.clientSecret);

  if (!clientId || !teamId || !clientSecret) {
    throw new Error(
      [
        `Profile '${config.profile}' is not ready for authenticated tests.`,
        'Run workdrive login manually first, or set WORKDRIVE_TEST_CLIENT_ID, WORKDRIVE_TEST_CLIENT_SECRET, and WORKDRIVE_TEST_TEAM_ID for auto-login.',
        'If the profile already exists, ensure its client secret is still available via keychain or the encrypted fallback store.'
      ].join(' ')
    );
  }

  runCli([
    'login',
    '--profile',
    config.profile,
    '--dc',
    dc,
    '--client-id',
    clientId,
    '--client-secret',
    clientSecret,
    '--team-id',
    teamId
  ]);

  if (!hasUsableSession()) {
    throw new Error(`Login completed, but users:get still failed for profile '${config.profile}'.`);
  }
}

function ensureProfileLooksSafe() {
  const profile = getProfile();
  if (!profile) {
    throw new Error(`Profile '${config.profile}' was not found in ${config.configDir}/config.json.`);
  }

  if (profile.name !== config.profile) {
    throw new Error(`Expected profile '${config.profile}' but found '${profile.name}'.`);
  }

  if (!profile.clientId) {
    throw new Error('Profile is missing clientId.');
  }

  if (!profile.workspaceId) {
    throw new Error('Profile is missing workspaceId/team root.');
  }

  if (!profile.refreshTokenRef) {
    throw new Error('Profile is missing refreshTokenRef.');
  }

  if ('clientSecret' in profile && profile.clientSecret) {
    throw new Error('Profile config exposed raw clientSecret; expected secret reference only.');
  }

  return profile;
}

function ensureProfileHasRequiredScopes() {
  const profile = ensureProfileLooksSafe();
  const scopes = Array.isArray(profile.scopes) ? profile.scopes : [];
  const missing = REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope));
  if (missing.length === 0) {
    const tokenSet = resolveStoredTokenSet(config.configDir, profile);
    if (!tokenSet?.scope) {
      return;
    }

    const grantedScopes = parseGrantedScopes(tokenSet.scope);
    const missingGranted = REQUIRED_SCOPES.filter((scope) => !grantedScopes.has(scope));
    if (missingGranted.length === 0) {
      return;
    }

    throw new Error(
      [
        `Profile '${config.profile}' config lists the required scopes, but the saved OAuth token is missing: ${missingGranted.join(', ')}.`,
        `Run \`workdrive login --profile ${config.profile} --add-scopes "${missingGranted.join(',')}"\` and complete consent again.`
      ].join(' ')
    );
  }

  throw new Error(
    [
      `Profile '${config.profile}' is missing required scopes: ${missing.join(', ')}.`,
      'Re-run login for this profile so Zoho consent includes the latest CLI scopes.'
    ].join(' ')
  );
}

function parseGrantedScopes(scopeString) {
  return new Set(
    String(scopeString ?? '')
      .split(/[,\s]+/)
      .map((scope) => scope.trim())
      .filter(Boolean)
  );
}

function ensureUsersGetLooksUsable(raw) {
  const envelope = parseJsonFromStdout(raw);
  if (envelope.status !== 200) {
    throw new Error(`users:get returned status ${envelope.status}; expected 200.`);
  }

  const body = envelope.body;
  if (!body || typeof body !== 'object' || !('data' in body)) {
    throw new Error('users:get --compact did not return a JSON API payload.');
  }
}

function buildCommandFailure(command, args, result) {
  const base = `Command failed: ${command} ${args.join(' ')}`;
  const stderr = trimOutput(result.stderr);
  const stdout = trimOutput(result.stdout);
  if (stderr) {
    return `${base} :: ${stderr}`;
  }

  if (stdout) {
    return `${base} :: ${stdout}`;
  }

  return base;
}

function trimOutput(value) {
  if (!value) {
    return '';
  }

  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > 400 ? `${trimmed.slice(0, 397)}...` : trimmed;
}

function commandText(command, args) {
  return [command, ...args].join(' ');
}

try {
  summary.runStep('Build', commandText(config.npmCommand, ['run', 'build']), () =>
    run(config.npmCommand, ['run', 'build'])
  );
  summary.runStep('Typecheck', commandText(config.npmCommand, ['run', 'typecheck']), () =>
    run(config.npmCommand, ['run', 'typecheck'])
  );
  summary.runStep('Unit tests', commandText(config.npmCommand, ['run', 'test']), () =>
    run(config.npmCommand, ['run', 'test'])
  );

  summary.runStep('CLI help', commandText(CLI[0], [CLI[1], '--help']), () => runCli(['--help']));
  summary.runStep('Login help', commandText(CLI[0], [CLI[1], 'login', '--help']), () => runCli(['login', '--help']));
  summary.runStep('files topic help', commandText(CLI[0], [CLI[1], 'files', '--help']), () => runCli(['files', '--help']));
  summary.runStep('sharing topic help', commandText(CLI[0], [CLI[1], 'sharing', '--help']), () => runCli(['sharing', '--help']));
  summary.runStep('links topic help', commandText(CLI[0], [CLI[1], 'links', '--help']), () => runCli(['links', '--help']));
  summary.runStep('data-templates topic help', commandText(CLI[0], [CLI[1], 'data-templates', '--help']), () => runCli(['data-templates', '--help']));
  summary.runStep('teams topic help', commandText(CLI[0], [CLI[1], 'teams', '--help']), () => runCli(['teams', '--help']));
  summary.runStep('files:list help', commandText(CLI[0], [CLI[1], 'files:list', '--help']), () => runCli(['files:list', '--help']));
  summary.runStep('sharing:get help', commandText(CLI[0], [CLI[1], 'sharing:get', '--help']), () => runCli(['sharing:get', '--help']));
  summary.runStep('links:get help', commandText(CLI[0], [CLI[1], 'links:get', '--help']), () => runCli(['links:get', '--help']));

  summary.runStep('Ensure login', `profile=${config.profile}`, () => ensureLogin());
  summary.runStep('Profile config safety', `${config.configDir}/config.json`, () => ensureProfileLooksSafe());
  summary.runStepWithStatus(
    'Profile scopes',
    `${config.configDir}/config.json scopes for ${config.profile}`,
    'STALE_PROFILE_SCOPES',
    () => ensureProfileHasRequiredScopes()
  );
  summary.runStep(
    'users:get compact',
    commandText(CLI[0], [CLI[1], '--profile', config.profile, '--compact', 'users:get']),
    () => ensureUsersGetLooksUsable(readStdout(runProfiledCli(['--compact', 'users:get'])))
  );

  summary.printSummary(`CLI Preflight Summary (${config.profile})`);
  process.stdout.write(`CLI preflight completed successfully for profile '${config.profile}'.\n`);
} catch (error) {
  summary.printSummary(`CLI Preflight Summary (${config.profile})`);
  process.stderr.write(
    [
      `Preflight failed: ${error.message}`,
      `If the session is expired or the scopes are stale, re-run login for profile '${config.profile}' before live E2E checks.`
    ].join('\n') + '\n'
  );
  process.exit(1);
}
