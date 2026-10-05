import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist', '**/coverage', 'mockup/**', 'apps/api/**', 'e2e/load/**', '**/node_modules'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Route tables and providers legitimately mix components with other exports.
    files: [
      '**/*.test.{ts,tsx}',
      '**/routes.tsx',
      '**/crumbs.tsx',
      'packages/ui/src/*.tsx',
      'apps/web/src/app/Shell.tsx',
    ],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
);
