#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCliOverlay } from './cli-overlay-utils.mjs';
import {
  isFallbackLikeCommandName,
  LEGACY_LIKE_TOPICS,
  loadSpecOperations
} from './generated-surface-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const specDir = path.join(repoRoot, 'resources', 'openapi', 'workdrive-openapi-json-specs');
const overlay = loadCliOverlay(path.join(repoRoot, 'src', 'core', 'discovery', 'cli-overrides.json'));

process.env.WD_CLI_TEST = '1';
const { buildProgram } = await import(path.join(repoRoot, 'dist/cli/index.cjs'));

const operations = loadSpecOperations(specDir);
const operationIds = new Set(operations.map((operation) => operation.operationId));
const overlayOperationIds = Object.keys(overlay.operations);
const missingOverlayTargets = overlayOperationIds.filter((operationId) => !operationIds.has(operationId));
const noOverlayOperations = operations.filter((operation) =>
  !(operation.operationId in overlay.operations)
  && !operation.tags.some((tag) => tag in overlay.tags)
);
const multiVariantWithoutExplicitOverlay = operations
  .filter((operation) => operation.variantCount > 1)
  .filter((operation) => {
    const override = overlay.operations[operation.operationId];
    return !override?.variants || override.variants.length === 0;
  });

const program = buildProgram();
const commandNames = program.commands.map((command) => command.name()).sort();
const topicNames = commandNames.filter((name) => !name.includes(':'));
const fallbackLikeCommands = commandNames.filter(isFallbackLikeCommandName);
const legacyTopicsPresent = LEGACY_LIKE_TOPICS.filter((topic) => topicNames.includes(topic));

const failures = [];

if (missingOverlayTargets.length > 0) {
  failures.push(`Overlay references missing operationIds: ${missingOverlayTargets.join(', ')}`);
}
if (noOverlayOperations.length > 0) {
  failures.push(
    `Operations missing overlay/tag coverage: ${noOverlayOperations.map((operation) => operation.operationId).join(', ')}`
  );
}
if (multiVariantWithoutExplicitOverlay.length > 0) {
  failures.push(
    `Multi-variant operations missing explicit overlay variants: ${multiVariantWithoutExplicitOverlay.map((operation) => operation.operationId).join(', ')}`
  );
}
if (fallbackLikeCommands.length > 0) {
  failures.push(`Fallback-like generated commands remain: ${fallbackLikeCommands.join(', ')}`);
}
if (legacyTopicsPresent.length > 0) {
  failures.push(`Legacy topic names remain: ${legacyTopicsPresent.join(', ')}`);
}

if (failures.length > 0) {
  console.error('Generated CLI surface verification failed:');
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log('Generated CLI surface verification passed.');
console.log(`- Spec operations: ${operations.length}`);
console.log(`- Commands: ${commandNames.length}`);
console.log(`- Overlay operations: ${overlayOperationIds.length}`);
