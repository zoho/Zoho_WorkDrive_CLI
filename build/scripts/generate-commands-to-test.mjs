#!/usr/bin/env node
/**
 * Regenerate docs/commands-to-test.txt from the current Commander registration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

process.env.WD_CLI_TEST = '1';
const { buildProgram } = await import(path.join(repoRoot, 'dist/cli/index.cjs'));

const program = buildProgram();
const names = program.commands.map((command) => command.name()).sort();

const CORE = new Set(['login']);

function group(name) {
  if (CORE.has(name)) return 'core';
  if (!name.includes(':')) return 'topic-help';
  return name.split(':')[0] ?? 'api';
}

const grouped = new Map();
for (const name of names) {
  const key = group(name);
  if (!grouped.has(key)) grouped.set(key, []);
  grouped.get(key).push(name);
}

const lines = [
  'WorkDrive CLI — Commands To Test',
  '================================',
  '',
  `Generated: ${new Date().toISOString().slice(0, 10)}`,
  `Total registered commands: ${names.length}`,
  'Source: runtime Commander registration from bundled OpenAPI specs + CLI overlay + handwritten login bootstrap',
  '',
  'How to use this file',
  '--------------------',
  '- Tier 1 (automated): covered by `npm run test` (unit/contract/e2e exit-code checks)',
  '- Tier 2 (smoke): run `workdrive <command> --help` for every command below',
  '- Tier 3 (live): run against a real WorkDrive profile with valid IDs and scopes',
  '- Regenerate: `npm run build && node build/scripts/generate-commands-to-test.mjs`',
  '',
  'Tier 1 — Automated in repo today',
  '--------------------------------',
  'npm run typecheck',
  'npm run lint',
  'npm run test',
  'npm run build',
  '',
  'Unit/contract highlights:',
  '- test/unit/cli-files-commands.test.ts — registration smoke for login + generated samples',
  '- test/unit/command-generator.test.ts — overlay precedence, sharing oneOf expansion, and fallback coverage',
  '- test/unit/spec-registry.test.ts — bundled OpenAPI load',
  '- test/unit/api-command-helpers.test.ts — generic path/body request helpers',
  '- test/contract/workdrive-client.test.ts — HTTP client mapping',
  '- test/e2e/exit-codes.test.ts — error classification',
  '',
  'Tier 2 — Help smoke (all commands)',
  '----------------------------------',
  'Example: workdrive sharing:create:publish --help',
  '',
  'Tier 3 — Live E2E scripts',
  '---------------------------',
  'npm run test:preflight',
  'npm run test:e2e   # current live coverage includes core file/comment/share/link flow plus broader generated namespace smoke',
  ''
];

for (const [key, title] of [
  ['core', 'Core (handwritten)'],
  ['topic-help', 'Namespace help topics (generated group pages)']
]) {
  const items = grouped.get(key) ?? [];
  if (items.length === 0) continue;
  lines.push(title);
  lines.push('-'.repeat(title.length));
  lines.push(...items, '');
  grouped.delete(key);
}

lines.push('Generated endpoint commands (from specs/)', '=========================================', '');

for (const key of [...grouped.keys()].sort((left, right) => left.localeCompare(right))) {
  const items = grouped.get(key) ?? [];
  lines.push(`[${key}] (${items.length})`);
  for (const item of items) lines.push(`  ${item}`);
  lines.push('');
}

lines.push('Flat command list (alphabetical)', '--------------------------------', ...names, '');

const outPath = path.join(repoRoot, 'docs/commands-to-test.txt');
fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(`Wrote ${outPath} (${names.length} commands)`);
