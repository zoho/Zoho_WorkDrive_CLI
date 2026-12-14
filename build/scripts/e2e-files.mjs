/**
 * Live E2E: exercises the current generated file-related CLI namespaces.
 *
 * Covered namespaces:
 * - files:*
 * - comments:*
 * - sharing:*
 * - links:*
 *
 * The runner uses `--compact` for machine-readable assertions and writes a
 * coverage report against `build/scripts/e2e-file-commands.manifest.json`.
 *
 * Env: see `build/scripts/e2e-config.mjs`. Required for your account:
 * - WORKDRIVE_TEST_PARENT_ID
 * - WORKDRIVE_TEST_PROFILE (optional; falls back to config default profile)
 *
 * If the profile is not already logged in, auto-login also needs:
 * - WORKDRIVE_TEST_CLIENT_ID
 * - WORKDRIVE_TEST_CLIENT_SECRET
 * - WORKDRIVE_TEST_TEAM_ID (or WORKDRIVE_TEST_WORKSPACE_ID legacy alias)
 */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { resolveStoredClientSecret } from './e2e-auth-helpers.mjs';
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

const flow = {
  buildReady: false,
  sessionReady: false,
  profileScopesReady: false
};

const state = {
  folderId: null,
  folderName: null,
  nestedFolderId: null,
  primaryFileId: null,
  nativeFileId: null,
  baseCommentId: null,
  replyCommentId: null,
  shareId: null,
  linkId: null
};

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

function trimOutput(value) {
  if (!value) {
    return '';
  }

  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > 400 ? `${trimmed.slice(0, 397)}...` : trimmed;
}

function describeResult(command, args, result) {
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

function buildCommandFailure(command, args, result) {
  return describeResult(command, args, result);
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
    throw new Error(
      `${label} returned status ${envelope.status}; expected one of ${allowedStatuses.join(', ')}`
    );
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

function hasEntityId(body, id) {
  return extractDataArray(body).some((entity) => entity?.id === id);
}

function ensureBuild() {
  if (!fs.existsSync(path.join(process.cwd(), 'dist', 'cli', 'index.cjs'))) {
    run(config.npmCommand, ['run', 'build']);
  }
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

  const loginArgs = [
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
  ];

  runCli(loginArgs);

  if (!hasUsableSession()) {
    throw new Error(`Login completed, but users:get still failed for profile '${config.profile}'.`);
  }
}

function ensureProfileHasRequiredScopes() {
  const profile = getProfile();
  const scopes = Array.isArray(profile?.scopes) ? profile.scopes : [];
  const missing = REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope));
  if (missing.length === 0) {
    return;
  }

  throw new Error(
    [
      `Profile '${config.profile}' is missing required scopes: ${missing.join(', ')}.`,
      'Re-run login for this profile so Zoho consent includes the latest CLI scopes.'
    ].join(' ')
  );
}

function ensureParentIdConfigured() {
  if (config.parentId) {
    return;
  }

  throw new Error(
    [
      'WORKDRIVE_TEST_PARENT_ID is required for live E2E.',
      'Set it to a disposable WorkDrive folder ID where the test can create and remove temporary content.'
    ].join(' ')
  );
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
    summary.mark(
      'NOT_RUN',
      name,
      command,
      typeof notRunDetails === 'function' ? notRunDetails() : notRunDetails
    );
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

function stepFilesCreateTempFolder() {
  const folderName = `wdcli-e2e-${Date.now()}`;
  const envelope = parseCompactEnvelope([
    'files:create',
    '--name',
    folderName,
    '--parent-id',
    config.parentId
  ]);
  expectStatus(envelope, [200, 201], 'files:create');
  state.folderId = extractFirstEntityId(envelope.body);
  state.folderName = folderName;
}

function stepFilesUploadPrimary() {
  const envelope = parseCompactEnvelope([
    'files:upload',
    '--parent-id',
    state.folderId,
    '--filename',
    `README-e2e-${Date.now()}.md`,
    '--content',
    'README.md'
  ]);
  expectStatus(envelope, [200, 201], 'files:upload');
  state.primaryFileId = extractFirstEntityId(envelope.body);
}

function stepFilesCreateNative() {
  const envelope = parseCompactEnvelope([
    'files:create-native',
    '--parent-id',
    state.folderId,
    '--name',
    `native-sheet-${Date.now()}`,
    '--service',
    'zohosheet'
  ]);
  expectStatus(envelope, [200, 201], 'files:create-native');
  state.nativeFileId = extractFirstEntityId(envelope.body);
}

function stepFilesList() {
  const envelope = parseCompactEnvelope([
    'files:list',
    '--folder-id',
    state.folderId,
    '--page[limit]',
    '50'
  ]);
  expectStatus(envelope, [200], 'files:list');
  if (!hasEntityId(envelope.body, state.primaryFileId)) {
    throw new Error('files:list did not include the uploaded primary file.');
  }
}

function stepFilesGet() {
  const envelope = parseCompactEnvelope([
    'files:get',
    '--resource-id',
    state.primaryFileId
  ]);
  expectStatus(envelope, [200], 'files:get');
  if (extractFirstEntityId(envelope.body) !== state.primaryFileId) {
    throw new Error('files:get did not return the requested file id.');
  }
}

function stepFilesBreadcrumbs() {
  const envelope = parseCompactEnvelope([
    'files:breadcrumbs',
    '--resource-id',
    state.primaryFileId
  ]);
  expectStatus(envelope, [200], 'files:breadcrumbs');
  if (!Array.isArray(envelope.body?.data) || envelope.body.data.length === 0) {
    throw new Error('files:breadcrumbs did not return breadcrumb data.');
  }
}

function stepFilesVersions() {
  const envelope = parseCompactEnvelope([
    'files:versions',
    '--resource-id',
    state.primaryFileId
  ]);
  expectStatus(envelope, [200], 'files:versions');
  if (!Array.isArray(envelope.body?.data)) {
    throw new Error('files:versions did not return a data array.');
  }
}

function stepFilesComments() {
  const envelope = parseCompactEnvelope([
    'files:comments',
    '--resource-id',
    state.primaryFileId
  ]);
  expectStatus(envelope, [200], 'files:comments');
  if (!Array.isArray(envelope.body?.data)) {
    throw new Error('files:comments did not return a data array.');
  }
}

function stepCommentsCreate() {
  const envelope = parseCompactEnvelope([
    'comments:create-comment',
    '--resource-id',
    state.primaryFileId,
    '--comment-html',
    'E2E base comment'
  ]);
  expectStatus(envelope, [200, 201], 'comments:create-comment');
  state.baseCommentId = extractFirstEntityId(envelope.body);
}

function stepCommentsGet() {
  const envelope = parseCompactEnvelope([
    'comments:get',
    '--comment-id',
    state.baseCommentId
  ]);
  expectStatus(envelope, [200], 'comments:get');
  if (extractFirstEntityId(envelope.body) !== state.baseCommentId) {
    throw new Error('comments:get did not return the requested comment id.');
  }
}

function stepCommentsReply() {
  const envelope = parseCompactEnvelope([
    'comments:create-reply',
    '--resource-id',
    state.primaryFileId,
    '--parent-comment-id',
    state.baseCommentId,
    '--comment-html',
    'E2E reply comment'
  ]);
  expectStatus(envelope, [200, 201], 'comments:create-reply');
  state.replyCommentId = extractFirstEntityId(envelope.body);
}

function stepCommentsUpdate() {
  const envelope = parseCompactEnvelope([
    'comments:update:edit',
    '--comment-id',
    state.baseCommentId,
    '--comment-html',
    'E2E updated comment'
  ]);
  expectStatus(envelope, [200], 'comments:update:edit');
}

function stepCommentsResolve() {
  const envelope = parseCompactEnvelope([
    'comments:update:resolve',
    '--comment-id',
    state.baseCommentId,
    '--resolved',
    'true'
  ]);
  expectStatus(envelope, [200], 'comments:update:resolve');
}

function stepCommentsReopen() {
  const envelope = parseCompactEnvelope([
    'comments:update:reopen',
    '--comment-id',
    state.baseCommentId,
    '--resolved',
    'false'
  ]);
  expectStatus(envelope, [200], 'comments:update:reopen');
}

function stepCommentsDelete() {
  for (const commentId of [state.replyCommentId, state.baseCommentId]) {
    if (!commentId) {
      continue;
    }

    const envelope = parseCompactEnvelope([
      'comments:delete',
      '--comment-id',
      commentId
    ]);
    expectStatus(envelope, [200, 204], 'comments:delete');
  }

  state.replyCommentId = null;
  state.baseCommentId = null;
}

function stepFilesRename() {
  const envelope = parseCompactEnvelope([
    'files:rename',
    '--resource-id',
    state.primaryFileId,
    '--new-name',
    'e2e-readme.md'
  ]);
  expectStatus(envelope, [200], 'files:rename');
}

function stepFilesCreateNestedFolder() {
  const envelope = parseCompactEnvelope([
    'files:create',
    '--name',
    'nested-e2e',
    '--parent-id',
    state.folderId
  ]);
  expectStatus(envelope, [200, 201], 'files:create (nested)');
  state.nestedFolderId = extractFirstEntityId(envelope.body);
}

function stepFilesMove() {
  const envelope = parseCompactEnvelope([
    'files:move',
    '--resource-id',
    state.primaryFileId,
    '--destination-id',
    state.nestedFolderId
  ]);
  expectStatus(envelope, [200], 'files:move');

  const nestedList = parseCompactEnvelope([
    'files:list',
    '--folder-id',
    state.nestedFolderId,
    '--page[limit]',
    '50'
  ]);
  expectStatus(nestedList, [200], 'files:list (nested verification)');
  if (!hasEntityId(nestedList.body, state.primaryFileId)) {
    throw new Error('files:move did not place the file in the nested folder.');
  }
}

function stepFilesDownload() {
  const outputPath = path.join(config.tmpRoot, 'e2e-files-download.md');
  const envelope = parseCompactEnvelope([
    'files:download',
    '--resource-id',
    state.primaryFileId,
    '--out',
    outputPath
  ]);
  expectStatus(envelope, [200], 'files:download');
  if (!fs.existsSync(outputPath)) {
    throw new Error(`files:download did not create ${outputPath}`);
  }
  if (!(typeof envelope.bytes === 'number' && envelope.bytes > 0)) {
    throw new Error('files:download did not report a positive byte count.');
  }
}

function stepFilesTrashRestore() {
  if (!state.nestedFolderId) {
    throw new Error('Nested folder id is missing for files:trash/files:restore validation.');
  }

  const trashEnvelope = parseCompactEnvelope([
    'files:trash',
    '--resource-id',
    state.nestedFolderId
  ]);
  expectStatus(trashEnvelope, [200], 'files:trash');

  const restoreEnvelope = parseCompactEnvelope([
    'files:restore',
    '--resource-id',
    state.nestedFolderId
  ]);
  expectStatus(restoreEnvelope, [200], 'files:restore');
}

function stepSharingCreateEveryone() {
  const envelope = parseCompactEnvelope([
    'sharing:create:share-everyone',
    '--resource-id',
    state.primaryFileId,
    '--shared-type',
    'everyone',
    '--role-id',
    '34'
  ]);
  expectStatus(envelope, [200, 201], 'sharing:create:share-everyone');
  state.shareId = extractFirstEntityId(envelope.body);
}

function stepSharingGet() {
  const envelope = parseCompactEnvelope([
    'sharing:get',
    '--share-id',
    state.shareId
  ]);
  expectStatus(envelope, [200], 'sharing:get');
  if (extractFirstEntityId(envelope.body) !== state.shareId) {
    throw new Error('sharing:get did not return the requested share id.');
  }
}

function stepSharingDelete() {
  const envelope = parseCompactEnvelope([
    'sharing:delete',
    '--share-id',
    state.shareId
  ]);
  expectStatus(envelope, [200, 204], 'sharing:delete');
  state.shareId = null;
}

function stepLinksCreateCustom() {
  const envelope = parseCompactEnvelope([
    'links:create:custom-link',
    '--resource-id',
    state.primaryFileId,
    '--link-name',
    `wdcli-e2e-link-${Date.now()}`,
    '--request-user-data',
    'false',
    '--allow-download',
    'true',
    '--password-text',
    config.linkPassword,
    '--role-id',
    '34'
  ]);
  expectStatus(envelope, [200, 201], 'links:create:custom-link');
  state.linkId = extractFirstEntityId(envelope.body);
}

function stepLinksGet() {
  const envelope = parseCompactEnvelope([
    'links:get',
    '--link-id',
    state.linkId
  ]);
  expectStatus(envelope, [200], 'links:get');
  if (extractFirstEntityId(envelope.body) !== state.linkId) {
    throw new Error('links:get did not return the requested link id.');
  }
}

function stepLinksUpdateDownload() {
  const envelope = parseCompactEnvelope([
    'links:update-download',
    '--link-id',
    state.linkId,
    '--allow-download',
    'false'
  ]);
  expectStatus(envelope, [200], 'links:update-download');
}

function stepLinksDelete() {
  const envelope = parseCompactEnvelope([
    'links:delete',
    '--link-id',
    state.linkId
  ]);
  expectStatus(envelope, [200, 204], 'links:delete');
  state.linkId = null;
}

function cleanupComment(commentId, label) {
  if (!commentId) {
    return;
  }

  const deleteArgs = ['--compact', 'comments:delete', '--comment-id', commentId];
  const result = runProfiledCli(deleteArgs, { allowFailure: true });
  if (result.status === 0) {
    summary.mark('PASS', label, profiledCommandText(deleteArgs), 'Comment cleanup succeeded.');
    return;
  }

  const detail = describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...deleteArgs], result);
  summary.mark('FAIL', label, `profile=${config.profile} cleanup comment ${commentId}`, detail);
  process.stderr.write(`${label} cleanup failed for ${commentId}: ${detail}\n`);
}

function cleanupShare(shareId, label) {
  if (!shareId) {
    return;
  }

  const args = ['--compact', 'sharing:delete', '--share-id', shareId];
  const result = runProfiledCli(args, { allowFailure: true });
  if (result.status === 0) {
    summary.mark('PASS', label, profiledCommandText(args), 'Share cleanup succeeded.');
    return;
  }

  const detail = describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...args], result);
  summary.mark('FAIL', label, `profile=${config.profile} cleanup share ${shareId}`, detail);
  process.stderr.write(`${label} cleanup failed for ${shareId}: ${detail}\n`);
}

function cleanupLink(linkId, label) {
  if (!linkId) {
    return;
  }

  const args = ['--compact', 'links:delete', '--link-id', linkId];
  const result = runProfiledCli(args, { allowFailure: true });
  if (result.status === 0) {
    summary.mark('PASS', label, profiledCommandText(args), 'Link cleanup succeeded.');
    return;
  }

  const detail = describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...args], result);
  summary.mark('FAIL', label, `profile=${config.profile} cleanup link ${linkId}`, detail);
  process.stderr.write(`${label} cleanup failed for ${linkId}: ${detail}\n`);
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
      `Permanent delete failed, trash fallback succeeded. ${describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...deleteArgs], deleteResult)}`
    );
    return;
  }

  const deleteDetail = describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...deleteArgs], deleteResult);
  const trashDetail = describeResult(CLI[0], [CLI[1], '--profile', config.profile, ...trashArgs], trashResult);
  const detail = `${deleteDetail} | fallback trash failed :: ${trashDetail}`;
  summary.mark('FAIL', label, `profile=${config.profile} cleanup ${resourceId}`, detail);
  process.stderr.write(`${label} cleanup failed for ${resourceId}: ${detail}\n`);
}

function cleanup() {
  cleanupComment(state.replyCommentId, 'Cleanup reply comment');
  cleanupComment(state.baseCommentId, 'Cleanup base comment');
  cleanupLink(state.linkId, 'Cleanup external link');
  cleanupShare(state.shareId, 'Cleanup everyone share');
  cleanupResource(state.primaryFileId, 'Cleanup primary file');
  cleanupResource(state.nestedFolderId, 'Cleanup nested folder');
  cleanupResource(state.folderId, 'Cleanup temp folder');
}

function commandText(command, args) {
  return [command, ...args].join(' ');
}

function profiledCommandText(args) {
  return commandText(CLI[0], [CLI[1], '--profile', config.profile, ...args]);
}

function loadCommandManifest() {
  const manifestPath = path.join(process.cwd(), 'scripts', 'e2e-file-commands.manifest.json');
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

const COMMAND_COVERAGE_MATCHERS = {
  'files:create': (s) => s.name === 'files:create temp folder' || s.name === 'files:create nested folder',
  'files:upload': (s) => s.name === 'files:upload primary file',
  'files:create-native': (s) => s.name === 'files:create-native',
  'files:list': (s) => s.name === 'files:list' || s.name === 'files:move',
  'files:get': (s) => s.name === 'files:get',
  'files:breadcrumbs': (s) => s.name === 'files:breadcrumbs',
  'files:versions': (s) => s.name === 'files:versions',
  'files:comments': (s) => s.name === 'files:comments',
  'files:rename': (s) => s.name === 'files:rename',
  'files:move': (s) => s.name === 'files:move',
  'files:download': (s) => s.name === 'files:download',
  'files:trash': (s) => s.name === 'files:trash + files:restore',
  'files:restore': (s) => s.name === 'files:trash + files:restore',
  'comments:create-comment': (s) => s.name === 'comments:create-comment',
  'comments:get': (s) => s.name === 'comments:get',
  'comments:create-reply': (s) => s.name === 'comments:create-reply',
  'comments:update:edit': (s) => s.name === 'comments:update:edit',
  'comments:update:resolve': (s) => s.name === 'comments:update:resolve',
  'comments:update:reopen': (s) => s.name === 'comments:update:reopen',
  'comments:delete': (s) => s.name === 'comments:delete',
  'sharing:create:share-everyone': (s) => s.name === 'sharing:create:share-everyone',
  'sharing:get': (s) => s.name === 'sharing:get',
  'sharing:delete': (s) => s.name === 'sharing:delete',
  'links:create:custom-link': (s) => s.name === 'links:create:custom-link',
  'links:get': (s) => s.name === 'links:get',
  'links:update-download': (s) => s.name === 'links:update-download',
  'links:delete': (s) => s.name === 'links:delete'
};

function aggregateStatuses(matches) {
  if (matches.length === 0) {
    return 'MISSING';
  }

  if (matches.some((step) => step.status === 'FAIL')) {
    return 'FAIL';
  }

  if (matches.some((step) => step.status === 'PASS')) {
    return 'PASS';
  }

  if (matches.some((step) => step.status === 'SKIP')) {
    return 'SKIP';
  }

  if (matches.every((step) => step.status === 'NOT_RUN')) {
    return 'NOT_RUN';
  }

  return 'OTHER';
}

function printFileCommandCoverageReport(steps) {
  const manifest = loadCommandManifest();
  const lines = [];
  const push = (line) => {
    lines.push(line);
    process.stdout.write(`${line}\n`);
  };

  push('');
  push('=== File command coverage (vs build/scripts/e2e-file-commands.manifest.json) ===');

  let missing = 0;
  let failed = 0;

  for (const listName of ['filesCommands', 'commentsCommands', 'sharingCommands', 'linksCommands']) {
    push('');
    push(`-- ${listName} --`);
    for (const cmd of manifest[listName]) {
      const matcher = COMMAND_COVERAGE_MATCHERS[cmd];
      const matches = matcher ? steps.filter(matcher) : [];
      const status = matcher ? aggregateStatuses(matches) : 'NO_MATCHER';
      push(`${status.padEnd(10)}  ${cmd}`);
      if (status === 'MISSING' || status === 'NO_MATCHER') {
        missing += 1;
      }

      if (status === 'FAIL') {
        failed += 1;
      }
    }
  }

  push('');
  push(
    'Legend: PASS = command step succeeded; NOT_RUN = prerequisites failed earlier; FAIL/MISSING/NO_MATCHER = investigate the command, runner, or manifest mapping.'
  );
  push(`Coverage gaps: ${missing} missing/no-matcher, ${failed} failed.`);

  const reportPath = process.env.WORKDRIVE_E2E_REPORT;
  return { reportPath, coverageText: `${lines.join('\n')}\n` };
}

fs.mkdirSync(config.tmpRoot, { recursive: true });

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
    name: 'Parent folder id',
    command: 'WORKDRIVE_TEST_PARENT_ID',
    canRun: () => flow.buildReady && flow.sessionReady && flow.profileScopesReady,
    notRunDetails: 'Build, login, or required-scope validation did not complete successfully.',
    action: () => ensureParentIdConfigured()
  });
  await runRecordedStep({
    name: 'files:create temp folder',
    command: profiledCommandText(['--compact', 'files:create', '--name', 'wdcli-e2e-<timestamp>', '--parent-id', config.parentId]),
    canRun: () => flow.buildReady && flow.sessionReady && flow.profileScopesReady && Boolean(config.parentId),
    notRunDetails: 'Build, login, scope validation, or parent folder id validation did not complete successfully.',
    action: () => stepFilesCreateTempFolder()
  });
  await runRecordedStep({
    name: 'files:upload primary file',
    command: profiledCommandText(['--compact', 'files:upload', '--parent-id', '<folderId>', '--filename', 'README-e2e-<timestamp>.md', '--content', 'README.md']),
    canRun: () => Boolean(state.folderId),
    notRunDetails: 'Temp folder was not created, so the primary upload could not run.',
    action: () => stepFilesUploadPrimary()
  });
  await runRecordedStep({
    name: 'files:create-native',
    command: profiledCommandText(['--compact', 'files:create-native', '--parent-id', '<folderId>', '--name', 'native-sheet-<timestamp>', '--service', 'zohosheet']),
    canRun: () => Boolean(state.folderId),
    notRunDetails: 'Temp folder was not created, so files:create-native was not run.',
    action: () => stepFilesCreateNative()
  });
  await runRecordedStep({
    name: 'files:list',
    command: profiledCommandText(['--compact', 'files:list', '--folder-id', '<folderId>', '--page[limit]', '50']),
    canRun: () => Boolean(state.folderId) && Boolean(state.primaryFileId),
    notRunDetails: 'Temp folder or primary file was unavailable, so files:list was not run.',
    action: () => stepFilesList()
  });
  await runRecordedStep({
    name: 'files:get',
    command: profiledCommandText(['--compact', 'files:get', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:get was not run.',
    action: () => stepFilesGet()
  });
  await runRecordedStep({
    name: 'files:breadcrumbs',
    command: profiledCommandText(['--compact', 'files:breadcrumbs', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:breadcrumbs was not run.',
    action: () => stepFilesBreadcrumbs()
  });
  await runRecordedStep({
    name: 'files:versions',
    command: profiledCommandText(['--compact', 'files:versions', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:versions was not run.',
    action: () => stepFilesVersions()
  });
  await runRecordedStep({
    name: 'files:comments',
    command: profiledCommandText(['--compact', 'files:comments', '--resource-id', '<fileId>']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:comments was not run.',
    action: () => stepFilesComments()
  });
  await runRecordedStep({
    name: 'comments:create-comment',
    command: profiledCommandText(['--compact', 'comments:create-comment', '--resource-id', '<fileId>', '--comment-html', 'E2E base comment']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so comments:create-comment was not run.',
    action: () => stepCommentsCreate()
  });
  await runRecordedStep({
    name: 'comments:get',
    command: profiledCommandText(['--compact', 'comments:get', '--comment-id', '<commentId>']),
    canRun: () => Boolean(state.baseCommentId),
    notRunDetails: 'Base comment was not created, so comments:get was not run.',
    action: () => stepCommentsGet()
  });
  await runRecordedStep({
    name: 'comments:create-reply',
    command: profiledCommandText(['--compact', 'comments:create-reply', '--resource-id', '<fileId>', '--parent-comment-id', '<commentId>', '--comment-html', 'E2E reply comment']),
    canRun: () => Boolean(state.primaryFileId) && Boolean(state.baseCommentId),
    notRunDetails: 'Primary file or base comment was unavailable, so comments:create-reply was not run.',
    action: () => stepCommentsReply()
  });
  await runRecordedStep({
    name: 'comments:update:edit',
    command: profiledCommandText(['--compact', 'comments:update:edit', '--comment-id', '<commentId>', '--comment-html', 'E2E updated comment']),
    canRun: () => Boolean(state.baseCommentId),
    notRunDetails: 'Base comment was not created, so comments:update:edit was not run.',
    action: () => stepCommentsUpdate()
  });
  await runRecordedStep({
    name: 'comments:update:resolve',
    command: profiledCommandText(['--compact', 'comments:update:resolve', '--comment-id', '<commentId>', '--resolved', 'true']),
    canRun: () => Boolean(state.baseCommentId),
    notRunDetails: 'Base comment was not created, so comments:update:resolve was not run.',
    action: () => stepCommentsResolve()
  });
  await runRecordedStep({
    name: 'comments:update:reopen',
    command: profiledCommandText(['--compact', 'comments:update:reopen', '--comment-id', '<commentId>', '--resolved', 'false']),
    canRun: () => Boolean(state.baseCommentId),
    notRunDetails: 'Base comment was not created, so comments:update:reopen was not run.',
    action: () => stepCommentsReopen()
  });
  await runRecordedStep({
    name: 'comments:delete',
    command: profiledCommandText(['--compact', 'comments:delete', '--comment-id', '<commentId>']),
    canRun: () => Boolean(state.baseCommentId),
    notRunDetails: 'Base comment was not created, so comments:delete was not run.',
    action: () => stepCommentsDelete()
  });
  await runRecordedStep({
    name: 'files:rename',
    command: profiledCommandText(['--compact', 'files:rename', '--resource-id', '<fileId>', '--new-name', 'e2e-readme.md']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:rename was not run.',
    action: () => stepFilesRename()
  });
  await runRecordedStep({
    name: 'files:create nested folder',
    command: profiledCommandText(['--compact', 'files:create', '--name', 'nested-e2e', '--parent-id', '<folderId>']),
    canRun: () => Boolean(state.folderId),
    notRunDetails: 'Temp folder was not created, so nested folder creation was not run.',
    action: () => stepFilesCreateNestedFolder()
  });
  await runRecordedStep({
    name: 'files:move',
    command: profiledCommandText(['--compact', 'files:move', '--resource-id', '<fileId>', '--destination-id', '<nestedFolderId>']),
    canRun: () => Boolean(state.primaryFileId) && Boolean(state.nestedFolderId),
    notRunDetails: 'Primary file or nested folder was unavailable, so files:move was not run.',
    action: () => stepFilesMove()
  });
  await runRecordedStep({
    name: 'files:download',
    command: profiledCommandText(['--compact', 'files:download', '--resource-id', '<fileId>', '--out', '<tmp>/e2e-files-download.md']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so files:download was not run.',
    action: () => stepFilesDownload()
  });
  await runRecordedStep({
    name: 'files:trash + files:restore',
    command: profiledCommandText(['--compact', 'files:trash', '--resource-id', '<nestedFolderId>']),
    canRun: () => Boolean(state.nestedFolderId),
    notRunDetails: 'Nested folder was not created, so files:trash/files:restore was not run.',
    action: () => stepFilesTrashRestore()
  });
  await runRecordedStep({
    name: 'sharing:create:share-everyone',
    command: profiledCommandText(['--compact', 'sharing:create:share-everyone', '--resource-id', '<fileId>', '--shared-type', 'everyone', '--role-id', '34']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so sharing:create:share-everyone was not run.',
    action: () => stepSharingCreateEveryone()
  });
  await runRecordedStep({
    name: 'sharing:get',
    command: profiledCommandText(['--compact', 'sharing:get', '--share-id', '<shareId>']),
    canRun: () => Boolean(state.shareId),
    notRunDetails: 'Everyone share was not created, so sharing:get was not run.',
    action: () => stepSharingGet()
  });
  await runRecordedStep({
    name: 'sharing:delete',
    command: profiledCommandText(['--compact', 'sharing:delete', '--share-id', '<shareId>']),
    canRun: () => Boolean(state.shareId),
    notRunDetails: 'Everyone share was not created, so sharing:delete was not run.',
    action: () => stepSharingDelete()
  });
  await runRecordedStep({
    name: 'links:create:custom-link',
    command: profiledCommandText(['--compact', 'links:create:custom-link', '--resource-id', '<fileId>', '--link-name', 'wdcli-e2e-link-<timestamp>', '--request-user-data', 'false', '--allow-download', 'true', '--password-text', '<password>', '--role-id', '34']),
    canRun: () => Boolean(state.primaryFileId),
    notRunDetails: 'Primary file was not uploaded, so links:create:custom-link was not run.',
    action: () => stepLinksCreateCustom()
  });
  await runRecordedStep({
    name: 'links:get',
    command: profiledCommandText(['--compact', 'links:get', '--link-id', '<linkId>']),
    canRun: () => Boolean(state.linkId),
    notRunDetails: 'External link was not created, so links:get was not run.',
    action: () => stepLinksGet()
  });
  await runRecordedStep({
    name: 'links:update-download',
    command: profiledCommandText(['--compact', 'links:update-download', '--link-id', '<linkId>', '--allow-download', 'false']),
    canRun: () => Boolean(state.linkId),
    notRunDetails: 'External link was not created, so links:update-download was not run.',
    action: () => stepLinksUpdateDownload()
  });
  await runRecordedStep({
    name: 'links:delete',
    command: profiledCommandText(['--compact', 'links:delete', '--link-id', '<linkId>']),
    canRun: () => Boolean(state.linkId),
    notRunDetails: 'External link was not created, so links:delete was not run.',
    action: () => stepLinksDelete()
  });

  cleanup();
  summary.printSummary(`CLI Live Test Summary (${config.profile})`);
  const steps = summary.getSteps();
  const report = printFileCommandCoverageReport(steps);
  writeE2eReport(report);
  if (hasBlockingFailures(steps)) {
    process.stderr.write('E2E completed with blocking failures.\n');
    process.exit(1);
  }
  process.stdout.write('E2E files workflow completed successfully.\n');
} catch (error) {
  process.stderr.write(`E2E failed: ${error.message}\n`);
  cleanup();
  summary.printSummary(`CLI Live Test Summary (${config.profile})`);
  const report = printFileCommandCoverageReport(summary.getSteps());
  writeE2eReport(report);
  process.exit(1);
}

function writeE2eReport(report) {
  if (!report.reportPath) {
    return;
  }

  const summaryText = summary.renderSummary(`CLI Live Test Summary (${config.profile})`);
  const combined = `${summaryText}\n\n${report.coverageText}`;
  fs.writeFileSync(report.reportPath, combined, 'utf8');
  process.stdout.write(`\nWrote E2E summary report to ${report.reportPath}\n`);
}

function hasBlockingFailures(steps) {
  return steps.some((step) => step.status === 'FAIL' || step.status === 'STALE_PROFILE_SCOPES');
}
