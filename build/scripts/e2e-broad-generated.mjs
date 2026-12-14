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
  'WorkDrive.users.READ',
  'WorkDrive.team.READ',
  'WorkDrive.team.admin.READ',
  'WorkDrive.teamfolders.READ',
  'WorkDrive.labels.READ',
  'WorkDrive.Collection.READ',
  'WorkDrive.files.CREATE',
  'WorkDrive.files.READ',
  'WorkDrive.files.UPDATE',
  'WorkDrive.files.DELETE',
  'ZohoFiles.files.READ',
  'WorkDrive.libraries.READ',
  'WorkDrive.libraries.categories.READ',
  'WorkDrive.libraries.sharing.READ',
  'WorkDrive.datatemplates.READ'
];

const flow = {
  buildReady: false,
  sessionReady: false,
  profileScopesReady: false,
  teamReady: false,
  parentReady: false
};

const state = {
  teamId: null,
  currentUserId: null,
  currentTeamMemberId: null,
  firstTeamfolderId: null,
  firstLabelId: null,
  firstCollectionId: null,
  templateLibraryId: null,
  tempFolderId: null,
  versionFileId: null,
  versionFileName: null,
  latestVersionNumber: null
};

fs.mkdirSync(config.tmpRoot, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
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

function trimOutput(value) {
  if (!value) {
    return '';
  }

  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > 400 ? `${trimmed.slice(0, 397)}...` : trimmed;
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

function parseCompactEnvelope(args) {
  const result = runProfiledCli(['--compact', ...args]);
  const stdout = readStdout(result);
  if (!stdout) {
    throw new Error(`Expected compact JSON output for ${profiledCommandText(['--compact', ...args])}`);
  }

  try {
    return parseJsonFromStdout(stdout);
  } catch (error) {
    throw new Error(
      `Could not parse compact JSON for ${profiledCommandText(['--compact', ...args])}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function expectStatus(envelope, allowedStatuses, label) {
  if (!allowedStatuses.includes(envelope.status)) {
    throw new Error(`${label} returned status ${envelope.status}; expected one of ${allowedStatuses.join(', ')}`);
  }
}

function extractDataArray(body) {
  if (!body || typeof body !== 'object') {
    return [];
  }

  const data = body.data;
  if (Array.isArray(data)) {
    return data;
  }

  if (data && typeof data === 'object') {
    return [data];
  }

  return [];
}

function extractFirstEntityId(body) {
  const entities = extractDataArray(body);
  const id = entities[0]?.id;
  if (!id || typeof id !== 'string') {
    throw new Error('Could not extract an entity id from the API response body.');
  }
  return id;
}

function extractFirstVersionNumber(body, fallback) {
  const entity = extractDataArray(body)[0];
  const attributes = entity?.attributes;
  const candidates = [
    attributes?.version,
    attributes?.version_number,
    attributes?.version_no,
    entity?.version
  ];

  for (const value of candidates) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
    if (typeof value === 'number') {
      return String(value);
    }
  }

  if (fallback) {
    return fallback;
  }

  throw new Error('Could not extract a version number from files:versions.');
}

function commandText(command, args) {
  return [command, ...args].join(' ');
}

function profiledCommandText(args) {
  return commandText(CLI[0], [CLI[1], '--profile', config.profile, ...args]);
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

function ensureBuild() {
  if (!fs.existsSync(path.join(process.cwd(), 'dist', 'cli', 'index.cjs'))) {
    run(config.npmCommand, ['run', 'build']);
  }
}

function ensureLogin() {
  if (hasUsableSession()) {
    return;
  }

  const existingProfile = getProfile();
  const clientId = config.clientId || existingProfile?.clientId;
  const teamId = config.teamId || existingProfile?.teamId || existingProfile?.workspaceId;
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

function ensureProfileHasRequiredScopes() {
  const profile = getProfile();
  const scopes = Array.isArray(profile?.scopes) ? profile.scopes : [];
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

function ensureTeamIdResolved() {
  const profile = getProfile();
  const teamId = config.teamId || profile?.teamId || profile?.workspaceId;
  if (!teamId) {
    throw new Error(
      [
        'Unable to determine the WorkDrive team ID for broad live validation.',
        'Set WORKDRIVE_TEST_TEAM_ID explicitly, or ensure the logged-in profile stores the team root id.'
      ].join(' ')
    );
  }

  state.teamId = teamId;
}

function ensureParentIdConfigured() {
  if (!config.parentId) {
    throw new Error(
      [
        'WORKDRIVE_TEST_PARENT_ID is required for broad live validation.',
        'Set it to a disposable WorkDrive folder ID where the test can create and remove temporary content.'
      ].join(' ')
    );
  }
}

async function runRecordedStep({
  name,
  command,
  action,
  canRun = () => true,
  notRunDetails = 'Prerequisite not satisfied.',
  failureStatus = 'FAIL',
  onSuccess
}) {
  if (!canRun()) {
    summary.mark('NOT_RUN', name, command, typeof notRunDetails === 'function' ? notRunDetails() : notRunDetails);
    return false;
  }

  try {
    await action();
    onSuccess?.();
    summary.mark('PASS', name, command, '');
    return true;
  } catch (error) {
    summary.mark(failureStatus, name, command, error instanceof Error ? error.message : String(error));
    return false;
  }
}

function stepUsersGet() {
  const envelope = parseCompactEnvelope(['users:get']);
  expectStatus(envelope, [200], 'users:get');
  state.currentUserId = extractFirstEntityId(envelope.body);
}

function stepTeamsCurrentUser() {
  const envelope = parseCompactEnvelope(['teams:current-user', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'teams:current-user');
  state.currentTeamMemberId = extractFirstEntityId(envelope.body);
}

function stepUsersTeams() {
  const envelope = parseCompactEnvelope(['users:teams', '--user-id', state.currentUserId]);
  expectStatus(envelope, [200], 'users:teams');
}

function stepTeamsInfo() {
  const envelope = parseCompactEnvelope(['teams:info', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'teams:info');
}

function stepTeamsSettings() {
  const envelope = parseCompactEnvelope(['teams:settings', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'teams:settings');
}

function stepTeamsUsers() {
  const envelope = parseCompactEnvelope(['teams:users', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'teams:users');
}

function stepTeamsGroups() {
  const envelope = parseCompactEnvelope(['teams:groups', '--team-id', state.teamId, '--page[limit]', '10']);
  expectStatus(envelope, [200], 'teams:groups');
}

function stepTeamsDataTemplates() {
  const envelope = parseCompactEnvelope(['teams:data-templates', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'teams:data-templates');
}

function stepTeamsFolders() {
  const envelope = parseCompactEnvelope(['teams:folders', '--team-id', state.teamId, '--page[limit]', '10']);
  expectStatus(envelope, [200], 'teams:folders');
  const first = extractDataArray(envelope.body)[0];
  state.firstTeamfolderId = typeof first?.id === 'string' ? first.id : null;
}

function stepTeamfolderInfo() {
  const envelope = parseCompactEnvelope(['teamfolders:info', '--teamfolder-id', state.firstTeamfolderId]);
  expectStatus(envelope, [200], 'teamfolders:info');
}

function stepTeamfolderSettings() {
  const envelope = parseCompactEnvelope(['teamfolders:settings', '--teamfolder-id', state.firstTeamfolderId]);
  expectStatus(envelope, [200], 'teamfolders:settings');
}

function stepTeamfolderSharedUsers() {
  const envelope = parseCompactEnvelope(['teamfolders:shared-users', '--teamfolder-id', state.firstTeamfolderId]);
  expectStatus(envelope, [200], 'teamfolders:shared-users');
}

function stepLabelsList() {
  const envelope = parseCompactEnvelope(['labels:list', '--team-member-id', state.currentTeamMemberId]);
  expectStatus(envelope, [200], 'labels:list');
  const entities = extractDataArray(envelope.body);
  state.firstLabelId = typeof entities[0]?.id === 'string' ? entities[0].id : null;
}

function stepLabelsGet() {
  const envelope = parseCompactEnvelope(['labels:get', '--label-id', state.firstLabelId]);
  expectStatus(envelope, [200], 'labels:get');
}

function stepTemplatesMyLibrary() {
  const envelope = parseCompactEnvelope([
    'templates:my-library',
    '--team-member-id',
    state.currentTeamMemberId,
    '--filter[type]',
    '2'
  ]);
  expectStatus(envelope, [200], 'templates:my-library');
  const entities = extractDataArray(envelope.body);
  state.templateLibraryId = typeof entities[0]?.id === 'string' ? entities[0].id : null;
}

function stepTemplatesLibrary() {
  const envelope = parseCompactEnvelope(['templates:library', '--library-id', state.templateLibraryId]);
  expectStatus(envelope, [200], 'templates:library');
}

function stepTemplatesPermissions() {
  const envelope = parseCompactEnvelope(['templates:permissions', '--library-id', state.templateLibraryId]);
  expectStatus(envelope, [200], 'templates:permissions');
}

function stepTemplatesCategories() {
  const envelope = parseCompactEnvelope(['templates:categories', '--library-id', state.templateLibraryId]);
  expectStatus(envelope, [200], 'templates:categories');
}

function stepFilesCreateTempFolder() {
  const envelope = parseCompactEnvelope([
    'files:create',
    '--name',
    `wdcli-broad-${Date.now()}`,
    '--parent-id',
    config.parentId
  ]);
  expectStatus(envelope, [200, 201], 'files:create');
  state.tempFolderId = extractFirstEntityId(envelope.body);
}

function stepFilesUploadVersionBase() {
  state.versionFileName = `version-smoke-${Date.now()}.md`;
  const envelope = parseCompactEnvelope([
    'files:upload',
    '--parent-id',
    state.tempFolderId,
    '--filename',
    state.versionFileName,
    '--content',
    path.join(process.cwd(), 'README.md')
  ]);
  expectStatus(envelope, [200, 201], 'files:upload');
  state.versionFileId = extractFirstEntityId(envelope.body);
}

function stepFilesVersionsBase() {
  const envelope = parseCompactEnvelope(['files:versions', '--resource-id', state.versionFileId]);
  expectStatus(envelope, [200], 'files:versions');
  state.latestVersionNumber = extractFirstVersionNumber(envelope.body, '1');
}

function stepVersionsUpload() {
  const envelope = parseCompactEnvelope([
    'versions:upload',
    '--parent-id',
    state.tempFolderId,
    '--filename',
    state.versionFileName,
    '--override-name-exist',
    'true',
    '--content',
    path.join(process.cwd(), 'README.md')
  ]);
  expectStatus(envelope, [200, 201], 'versions:upload');
}

function stepFilesVersionsAfterUpload() {
  const envelope = parseCompactEnvelope(['files:versions', '--resource-id', state.versionFileId]);
  expectStatus(envelope, [200], 'files:versions after version upload');
  state.latestVersionNumber = extractFirstVersionNumber(envelope.body, '2');
}

function stepVersionsDownload() {
  const outputPath = path.join(config.tmpRoot, 'broad-version-download.bin');
  const result = runProfiledCli([
    '--compact',
    'versions:download',
    '--resource-id',
    state.versionFileId,
    '--version-number',
    state.latestVersionNumber,
    '--out',
    outputPath
  ]);
  if (!fs.existsSync(outputPath)) {
    throw new Error(`versions:download did not create ${outputPath}`);
  }

  const stats = fs.statSync(outputPath);
  if (stats.size <= 0) {
    throw new Error('versions:download created an empty output file.');
  }

  const stdout = readStdout(result);
  if (!stdout) {
    return;
  }

  try {
    const envelope = parseJsonFromStdout(stdout);
    expectStatus(envelope, [200], 'versions:download');
  } catch {
    // Some download operations may still emit non-JSON stdout while correctly writing the file.
  }
}

function stepWorkflowsTeamWorkflows() {
  const envelope = parseCompactEnvelope(['workflows:team-workflows', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'workflows:team-workflows');
}

function stepWorkflowsUserInstances() {
  const envelope = parseCompactEnvelope([
    'workflows:user-instances',
    '--team-member-id',
    state.currentTeamMemberId,
    '--filter[instance-role]',
    'creator',
    '--page[limit]',
    '10'
  ]);
  expectStatus(envelope, [200], 'workflows:user-instances');
}

function stepWorkflowsResourceInstances() {
  const envelope = parseCompactEnvelope([
    'workflows:resource-instances',
    '--resource-id',
    state.versionFileId,
    '--page[limit]',
    '10'
  ]);
  expectStatus(envelope, [200], 'workflows:resource-instances');
}

function stepCollectionsLinks() {
  const envelope = parseCompactEnvelope(['collections:links', '--team-id', state.teamId]);
  expectStatus(envelope, [200], 'collections:links');
  const entities = extractDataArray(envelope.body);
  state.firstCollectionId = typeof entities[0]?.id === 'string' ? entities[0].id : null;
}

function stepCollectionsGet() {
  const envelope = parseCompactEnvelope(['collections:get', '--collection-id', state.firstCollectionId]);
  expectStatus(envelope, [200], 'collections:get');
}

function stepCollectionsSubmissions() {
  const envelope = parseCompactEnvelope(['collections:submissions', '--collection-id', state.firstCollectionId, '--page[limit]', '10']);
  expectStatus(envelope, [200], 'collections:submissions');
}

function cleanupResource(resourceId, label) {
  if (!resourceId) {
    return;
  }

  const deleteArgs = ['--compact', 'files:permanent-delete', '--resource-id', resourceId];
  const deleteResult = runProfiledCli(deleteArgs, { allowFailure: true });
  if (deleteResult.status === 0) {
    summary.mark('PASS', label, profiledCommandText(deleteArgs), 'Permanent delete cleanup succeeded.');
    return;
  }

  const trashArgs = ['--compact', 'files:trash', '--resource-id', resourceId];
  const trashResult = runProfiledCli(trashArgs, { allowFailure: true });
  if (trashResult.status === 0) {
    summary.mark(
      'PASS',
      label,
      profiledCommandText(trashArgs),
      `Permanent delete failed, trash fallback succeeded. ${buildCommandFailure(CLI[0], [CLI[1], '--profile', config.profile, ...deleteArgs], deleteResult)}`
    );
    return;
  }

  summary.mark(
    'FAIL',
    label,
    `profile=${config.profile} cleanup ${resourceId}`,
    `${buildCommandFailure(CLI[0], [CLI[1], '--profile', config.profile, ...deleteArgs], deleteResult)} | fallback trash failed :: ${buildCommandFailure(CLI[0], [CLI[1], '--profile', config.profile, ...trashArgs], trashResult)}`
  );
}

function cleanup() {
  cleanupResource(state.tempFolderId, 'Cleanup broad temp folder');
}

function hasBlockingFailures(steps) {
  return steps.some((step) => step.status === 'FAIL' || step.status === 'STALE_PROFILE_SCOPES');
}

try {
  await runRecordedStep({
    name: 'Ensure build',
    command: 'dist/cli/index.cjs exists or npm run build',
    action: () => ensureBuild(),
    onSuccess: () => {
      flow.buildReady = true;
    }
  });
  await runRecordedStep({
    name: 'Ensure login',
    command: profiledCommandText(['--compact', 'users:get']),
    canRun: () => flow.buildReady,
    notRunDetails: 'Build step failed, so authenticated CLI checks were not attempted.',
    action: () => ensureLogin(),
    onSuccess: () => {
      flow.sessionReady = true;
    }
  });
  await runRecordedStep({
    name: 'Profile scopes',
    command: `profile=${config.profile} scopes in ${config.configDir}/config.json`,
    canRun: () => flow.sessionReady,
    notRunDetails: 'Login step failed, so profile scope validation was not attempted.',
    failureStatus: 'STALE_PROFILE_SCOPES',
    action: () => ensureProfileHasRequiredScopes(),
    onSuccess: () => {
      flow.profileScopesReady = true;
    }
  });
  await runRecordedStep({
    name: 'Resolve team id',
    command: `profile=${config.profile} team id`,
    canRun: () => flow.profileScopesReady,
    notRunDetails: 'Required-scope validation did not complete successfully.',
    action: () => ensureTeamIdResolved(),
    onSuccess: () => {
      flow.teamReady = true;
    }
  });
  await runRecordedStep({
    name: 'Parent folder id',
    command: 'WORKDRIVE_TEST_PARENT_ID',
    canRun: () => flow.teamReady,
    notRunDetails: 'Team resolution did not complete successfully.',
    action: () => ensureParentIdConfigured(),
    onSuccess: () => {
      flow.parentReady = true;
    }
  });

  await runRecordedStep({
    name: 'users:get',
    command: profiledCommandText(['--compact', 'users:get']),
    canRun: () => flow.teamReady,
    notRunDetails: 'Team resolution did not complete successfully.',
    action: () => stepUsersGet()
  });
  await runRecordedStep({
    name: 'teams:current-user',
    command: profiledCommandText(['--compact', 'teams:current-user', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsCurrentUser()
  });
  await runRecordedStep({
    name: 'users:teams',
    command: profiledCommandText(['--compact', 'users:teams', '--user-id', '<userId>']),
    canRun: () => Boolean(state.currentUserId),
    notRunDetails: 'Current user ID was not resolved.',
    action: () => stepUsersTeams()
  });
  await runRecordedStep({
    name: 'teams:info',
    command: profiledCommandText(['--compact', 'teams:info', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsInfo()
  });
  await runRecordedStep({
    name: 'teams:settings',
    command: profiledCommandText(['--compact', 'teams:settings', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsSettings()
  });
  await runRecordedStep({
    name: 'teams:users',
    command: profiledCommandText(['--compact', 'teams:users', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsUsers()
  });
  await runRecordedStep({
    name: 'teams:groups',
    command: profiledCommandText(['--compact', 'teams:groups', '--team-id', '<teamId>', '--page[limit]', '10']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsGroups()
  });
  await runRecordedStep({
    name: 'teams:data-templates',
    command: profiledCommandText(['--compact', 'teams:data-templates', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsDataTemplates()
  });
  await runRecordedStep({
    name: 'teams:folders',
    command: profiledCommandText(['--compact', 'teams:folders', '--team-id', '<teamId>', '--page[limit]', '10']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepTeamsFolders()
  });
  await runRecordedStep({
    name: 'teamfolders:info',
    command: profiledCommandText(['--compact', 'teamfolders:info', '--teamfolder-id', '<teamfolderId>']),
    canRun: () => Boolean(state.firstTeamfolderId),
    notRunDetails: 'teams:folders did not return a team folder in this tenant.',
    action: () => stepTeamfolderInfo()
  });
  await runRecordedStep({
    name: 'teamfolders:settings',
    command: profiledCommandText(['--compact', 'teamfolders:settings', '--teamfolder-id', '<teamfolderId>']),
    canRun: () => Boolean(state.firstTeamfolderId),
    notRunDetails: 'teams:folders did not return a team folder in this tenant.',
    action: () => stepTeamfolderSettings()
  });
  await runRecordedStep({
    name: 'teamfolders:shared-users',
    command: profiledCommandText(['--compact', 'teamfolders:shared-users', '--teamfolder-id', '<teamfolderId>']),
    canRun: () => Boolean(state.firstTeamfolderId),
    notRunDetails: 'teams:folders did not return a team folder in this tenant.',
    action: () => stepTeamfolderSharedUsers()
  });
  await runRecordedStep({
    name: 'labels:list',
    command: profiledCommandText(['--compact', 'labels:list', '--team-member-id', '<teamMemberId>']),
    canRun: () => Boolean(state.currentTeamMemberId),
    notRunDetails: 'Current team member ID was not resolved.',
    action: () => stepLabelsList()
  });
  await runRecordedStep({
    name: 'labels:get',
    command: profiledCommandText(['--compact', 'labels:get', '--label-id', '<labelId>']),
    canRun: () => Boolean(state.firstLabelId),
    notRunDetails: 'labels:list did not return a label in this tenant.',
    action: () => stepLabelsGet()
  });
  await runRecordedStep({
    name: 'templates:my-library',
    command: profiledCommandText(['--compact', 'templates:my-library', '--team-member-id', '<teamMemberId>', '--filter[type]', '2']),
    canRun: () => Boolean(state.currentTeamMemberId),
    notRunDetails: 'Current team member ID was not resolved.',
    action: () => stepTemplatesMyLibrary()
  });
  await runRecordedStep({
    name: 'templates:library',
    command: profiledCommandText(['--compact', 'templates:library', '--library-id', '<libraryId>']),
    canRun: () => Boolean(state.templateLibraryId),
    notRunDetails: 'My Templates library was not returned in this tenant.',
    action: () => stepTemplatesLibrary()
  });
  await runRecordedStep({
    name: 'templates:permissions',
    command: profiledCommandText(['--compact', 'templates:permissions', '--library-id', '<libraryId>']),
    canRun: () => Boolean(state.templateLibraryId),
    notRunDetails: 'My Templates library was not returned in this tenant.',
    action: () => stepTemplatesPermissions()
  });
  await runRecordedStep({
    name: 'templates:categories',
    command: profiledCommandText(['--compact', 'templates:categories', '--library-id', '<libraryId>']),
    canRun: () => Boolean(state.templateLibraryId),
    notRunDetails: 'My Templates library was not returned in this tenant.',
    action: () => stepTemplatesCategories()
  });
  await runRecordedStep({
    name: 'files:create broad temp folder',
    command: profiledCommandText(['--compact', 'files:create', '--name', 'wdcli-broad-<timestamp>', '--parent-id', config.parentId]),
    canRun: () => flow.parentReady,
    notRunDetails: 'Parent folder id validation did not complete successfully.',
    action: () => stepFilesCreateTempFolder()
  });
  await runRecordedStep({
    name: 'files:upload broad version base',
    command: profiledCommandText(['--compact', 'files:upload', '--parent-id', '<folderId>', '--filename', 'version-smoke-<timestamp>.md', '--content', 'README.md']),
    canRun: () => Boolean(state.tempFolderId),
    notRunDetails: 'Broad temp folder was not created.',
    action: () => stepFilesUploadVersionBase()
  });
  await runRecordedStep({
    name: 'files:versions base',
    command: profiledCommandText(['--compact', 'files:versions', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.versionFileId),
    notRunDetails: 'Base version file was not uploaded.',
    action: () => stepFilesVersionsBase()
  });
  await runRecordedStep({
    name: 'versions:upload',
    command: profiledCommandText(['--compact', 'versions:upload', '--parent-id', '<folderId>', '--filename', '<filename>', '--override-name-exist', 'true', '--content', 'README.md']),
    canRun: () => Boolean(state.tempFolderId) && Boolean(state.versionFileName),
    notRunDetails: 'Broad temp folder or base version filename was unavailable.',
    action: () => stepVersionsUpload()
  });
  await runRecordedStep({
    name: 'files:versions after upload',
    command: profiledCommandText(['--compact', 'files:versions', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.versionFileId),
    notRunDetails: 'Base version file was not uploaded.',
    action: () => stepFilesVersionsAfterUpload()
  });
  await runRecordedStep({
    name: 'versions:download',
    command: profiledCommandText(['--compact', 'versions:download', '--resource-id', '<fileId>', '--version-number', '<version>', '--out', '<tmp>/broad-version-download.bin']),
    canRun: () => Boolean(state.versionFileId) && Boolean(state.latestVersionNumber),
    notRunDetails: 'Version file or version number was not available.',
    action: () => stepVersionsDownload()
  });
  await runRecordedStep({
    name: 'workflows:team-workflows',
    command: profiledCommandText(['--compact', 'workflows:team-workflows', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepWorkflowsTeamWorkflows()
  });
  await runRecordedStep({
    name: 'workflows:user-instances',
    command: profiledCommandText(['--compact', 'workflows:user-instances', '--team-member-id', '<teamMemberId>', '--filter[instance-role]', 'creator', '--page[limit]', '10']),
    canRun: () => Boolean(state.currentTeamMemberId),
    notRunDetails: 'Current team member ID was not resolved.',
    action: () => stepWorkflowsUserInstances()
  });
  await runRecordedStep({
    name: 'workflows:resource-instances',
    command: profiledCommandText(['--compact', 'workflows:resource-instances', '--resource-id', '<fileId>', '--page[limit]', '10']),
    canRun: () => Boolean(state.versionFileId),
    notRunDetails: 'Base version file was not uploaded.',
    action: () => stepWorkflowsResourceInstances()
  });
  await runRecordedStep({
    name: 'collections:links',
    command: profiledCommandText(['--compact', 'collections:links', '--team-id', '<teamId>']),
    canRun: () => Boolean(state.teamId),
    notRunDetails: 'Team ID was not resolved.',
    action: () => stepCollectionsLinks()
  });
  await runRecordedStep({
    name: 'collections:get',
    command: profiledCommandText(['--compact', 'collections:get', '--collection-id', '<collectionId>']),
    canRun: () => Boolean(state.firstCollectionId),
    notRunDetails: 'collections:links did not return a collection in this tenant.',
    action: () => stepCollectionsGet()
  });
  await runRecordedStep({
    name: 'collections:submissions',
    command: profiledCommandText(['--compact', 'collections:submissions', '--collection-id', '<collectionId>', '--page[limit]', '10']),
    canRun: () => Boolean(state.firstCollectionId),
    notRunDetails: 'collections:links did not return a collection in this tenant.',
    action: () => stepCollectionsSubmissions()
  });

  cleanup();
  summary.printSummary(`CLI Broad Live Smoke Summary (${config.profile})`);
  const steps = summary.getSteps();
  if (hasBlockingFailures(steps)) {
    process.stderr.write('Broad live smoke completed with blocking failures.\n');
    process.exit(1);
  }
  process.stdout.write('Broad generated namespace smoke completed successfully.\n');
} catch (error) {
  process.stderr.write(`Broad live smoke failed: ${error.message}\n`);
  cleanup();
  summary.printSummary(`CLI Broad Live Smoke Summary (${config.profile})`);
  process.exit(1);
}
