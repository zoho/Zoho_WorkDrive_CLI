import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'scripts/**',
      'build/scripts/**',
      'tsup.config.bundled*.mjs'
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended
);
