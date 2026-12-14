#!/usr/bin/env node
/**
 * Serve OpenAPI JSON files over HTTP for local `workdrive specs:update` testing.
 *
 * Usage:
 *   npm run specs:serve-local -- --dir /path/to/spec_files
 *   node build/scripts/serve-local-specs.mjs --dir /path/to/spec_files --port 8791
 *
 * Hashed CDN-style names (`workdrive_openapi_*_spec-<hash>.json`) are exposed as
 * stable `workdrive_openapi_*_spec.json` URLs.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(repoRoot, 'dist', 'cli', 'index.cjs');
const child = spawn(process.execPath, [cli, 'specs:serve', ...process.argv.slice(2)], {
  stdio: 'inherit'
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
