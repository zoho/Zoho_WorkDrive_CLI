#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFallbackLikeCommandName } from './generated-surface-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

process.env.WD_CLI_TEST = '1';
const { buildProgram } = await import(path.join(repoRoot, 'dist/cli/index.cjs'));

const program = buildProgram();
const commandNames = program.commands
  .map((command) => command.name())
  .filter((name) => name.includes(':'))
  .sort();

const fallbackLike = commandNames.filter(isFallbackLikeCommandName);

const lines = [
  'WorkDrive CLI — Fallback Command Report',
  '=======================================',
  '',
  `Generated: ${new Date().toISOString()}`,
  `Fallback-like commands: ${fallbackLike.length}`,
  '',
  'These commands still look like raw OAS-derived fallbacks or weakly-normalized names.',
  'Use this report to prioritize the next CLI overlay pass.',
  ''
];

for (const name of fallbackLike) {
  lines.push(`- ${name}`);
}

lines.push('');

const outPath = path.join(repoRoot, 'docs', 'command-fallback-report.txt');
fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`Wrote ${outPath} (${fallbackLike.length} fallback-like commands)`);
