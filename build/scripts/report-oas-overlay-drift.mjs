#!/usr/bin/env node
import fs from 'node:fs';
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
const explicitOperationOverrides = operations.filter((operation) => operation.operationId in overlay.operations);
const tagAliasOperations = operations.filter((operation) =>
  !(operation.operationId in overlay.operations)
  && operation.tags.some((tag) => tag in overlay.tags)
);
const noOverlayOperations = operations.filter((operation) =>
  !(operation.operationId in overlay.operations)
  && !operation.tags.some((tag) => tag in overlay.tags)
);
const multiVariantOperations = operations.filter((operation) => operation.variantCount > 1);
const multiVariantWithoutExplicitOverlay = multiVariantOperations.filter((operation) => {
  const override = overlay.operations[operation.operationId];
  return !override?.variants || override.variants.length === 0;
});

const program = buildProgram();
const commandNames = program.commands.map((command) => command.name()).sort();
const topicNames = commandNames.filter((name) => !name.includes(':'));
const fallbackLikeCommands = commandNames.filter(isFallbackLikeCommandName);
const legacyTopicsPresent = LEGACY_LIKE_TOPICS.filter((topic) => topicNames.includes(topic));

const operationsByTagWithoutExplicitOverride = summarizeByPrimaryTag(noOverlayOperations);
const operationsByTagWithOnlyAlias = summarizeByPrimaryTag(tagAliasOperations);

const lines = [
  'WorkDrive CLI — OAS / Overlay Drift Report',
  '===========================================',
  '',
  `Generated: ${new Date().toISOString()}`,
  '',
  'Summary',
  '-------',
  `Spec files: ${fs.readdirSync(specDir).filter((file) => file.endsWith('.json')).length}`,
  `Spec operations: ${operations.length}`,
  `Generated commands (including topics + login): ${commandNames.length}`,
  `Overlay tag aliases: ${Object.keys(overlay.tags).length}`,
  `Overlay operation overrides: ${overlayOperationIds.length}`,
  `Operations with explicit operation override: ${explicitOperationOverrides.length}`,
  `Operations using tag alias only: ${tagAliasOperations.length}`,
  `Operations with no overlay entry or tag alias: ${noOverlayOperations.length}`,
  `Multi-variant operations: ${multiVariantOperations.length}`,
  `Multi-variant operations without explicit overlay variants: ${multiVariantWithoutExplicitOverlay.length}`,
  `Fallback-like generated commands: ${fallbackLikeCommands.length}`,
  `Legacy raw topic names still present: ${legacyTopicsPresent.length}`,
  '',
  'Overlay integrity',
  '-----------------',
  missingOverlayTargets.length === 0
    ? '- No overlay operation entries are pointing to missing spec operationIds.'
    : `- Overlay references missing spec operationIds: ${missingOverlayTargets.join(', ')}`,
  legacyTopicsPresent.length === 0
    ? '- No legacy raw topic names remain in the generated surface.'
    : `- Legacy raw topic names still present: ${legacyTopicsPresent.join(', ')}`,
  '',
  'Operations With Tag Alias Only',
  '------------------------------',
  ...renderTagSummary(operationsByTagWithOnlyAlias),
  '',
  'Operations With No Overlay Or Tag Alias',
  '---------------------------------------',
  ...renderTagSummary(operationsByTagWithoutExplicitOverride),
  '',
  'Multi-variant Operations Missing Explicit Variant Overlay',
  '--------------------------------------------------------',
  ...renderOperationList(multiVariantWithoutExplicitOverlay),
  '',
  'Fallback-like Generated Commands',
  '--------------------------------',
  ...renderStringList(fallbackLikeCommands),
  ''
];

const outPath = path.join(repoRoot, 'docs', 'oas-overlay-drift-report.txt');
fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`Wrote ${outPath}`);

function summarizeByPrimaryTag(items) {
  const counts = new Map();
  for (const item of items) {
    const key = item.tags[0] ?? '(untagged)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts.entries()].sort((left, right) => {
    if (right[1] !== left[1]) {
      return right[1] - left[1];
    }
    return left[0].localeCompare(right[0]);
  });
}

function renderTagSummary(entries) {
  if (entries.length === 0) {
    return ['- none'];
  }

  return entries.map(([tag, count]) => `- ${tag}: ${count}`);
}

function renderOperationList(items) {
  if (items.length === 0) {
    return ['- none'];
  }

  return items
    .map((item) => `- ${item.operationId} (${item.method} ${item.path}) from ${item.sourceFile}`)
    .sort((left, right) => left.localeCompare(right));
}

function renderStringList(items) {
  if (items.length === 0) {
    return ['- none'];
  }

  return items.map((item) => `- ${item}`);
}
