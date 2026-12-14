#!/usr/bin/env node
// Runs vitest with coverage and fails (exit 1) if any file is below the threshold.
// Usage: node build/scripts/check-coverage.mjs [threshold]   (or COVERAGE_THRESHOLD=100)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const threshold = Number(process.argv[2] ?? process.env.COVERAGE_THRESHOLD ?? 99);
if (!Number.isFinite(threshold)) {
  console.error('Invalid coverage threshold');
  process.exit(1);
}

const root = process.cwd();
const summaryPath = path.join(root, 'coverage', 'coverage-summary.json');
rmSync(summaryPath, { force: true });

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = spawnSync(
  npm,
  [
    'run', 'test:coverage', '--',
    '--config', 'build/node/vitest.config.ts',
    '--coverage.reporter=text',
    '--coverage.reporter=json-summary'
  ],
  { stdio: 'inherit', cwd: root }
);

if (run.status !== 0) {
  console.error(`\nTests failed (exit ${run.status ?? 'signal'}).`);
  process.exit(1);
}
if (!existsSync(summaryPath)) {
  console.error(`\nCoverage summary not found at ${summaryPath}`);
  process.exit(1);
}

const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
const metrics = ['statements', 'branches', 'functions', 'lines'];
const failures = [];

for (const [file, data] of Object.entries(summary)) {
  if (file === 'total') continue;
  const low = metrics.filter((m) => data[m].total > 0 && data[m].pct < threshold);
  if (low.length) {
    failures.push({ file: path.relative(root, file), low: low.map((m) => `${m} ${data[m].pct}%`) });
  }
}

if (failures.length) {
  console.error(`\nCoverage below ${threshold}% in ${failures.length} file(s):`);
  for (const f of failures) console.error(`  ${f.file}: ${f.low.join(', ')}`);
  process.exit(1);
}
console.log(`\nAll files meet the ${threshold}% coverage threshold.`);
