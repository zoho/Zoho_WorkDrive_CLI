import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';

const configDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  entry: {
    'cli/index': path.resolve(configDir, '../../src/cli/index.ts')
  },
  external: ['keytar'],
  tsconfig: path.resolve(configDir, 'tsconfig.json'),
  format: ['cjs'],
  target: 'node24',
  splitting: false,
  sourcemap: true,
  dts: true,
  clean: true,
  shims: false,
  banner: {
    js: '#!/usr/bin/env node'
  }
});
