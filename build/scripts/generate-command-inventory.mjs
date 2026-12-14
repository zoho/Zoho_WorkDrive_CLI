#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

process.env.WD_CLI_TEST = '1';
const { buildProgram } = await import(path.join(repoRoot, 'dist/cli/index.cjs'));

const program = buildProgram();
const commands = program.commands
  .map((command) => ({
    name: command.name(),
    description: command.summary() ?? command.description() ?? '',
    topic: !command.name().includes(':')
  }))
  .sort((left, right) => left.name.localeCompare(right.name));

const output = {
  generatedAt: new Date().toISOString(),
  totalCommands: commands.length,
  commands
};

const outPath = path.join(repoRoot, 'docs', 'command-inventory.json');
fs.writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
console.log(`Wrote ${outPath} (${commands.length} commands)`);
