import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist', 'node_modules']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx,js}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ['src/**/*.worker.ts'],
    languageOptions: { globals: globals.worker },
  },
  {
    files: ['*.config.{js,ts}', 'scripts/**/*.{js,mjs}', 'tests/**/*.{ts,tsx,mjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/**/*.js', 'scripts/**/*.{js,mjs}'],
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
]);
