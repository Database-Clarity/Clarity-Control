import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'legacy/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '.agents/**',
      '**/.wrangler/**',
      'scripts/publisher/template/.publisher/publisher.mjs',
    ],
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-syntax': [
        'error',
        // Core judges by the older rule unless it gets a time: a page asks the one file that knows.
        ...[
          'ImportDeclaration:not([source.value=/translationAge$/]) > ImportSpecifier[imported.name=/NAMES/]',
          'MemberExpression[property.name=/NAMES/]',
        ].map((selector) => ({
          selector: selector.replace(
            'NAMES',
            '^(usesEnglishFallback|translationStateOf|translationQueue|outdatedTranslations)$',
          ),
          message: 'Import it from services/translationAge.',
        })),
      ],
    },
  },
  {
    files: ['apps/web/src/services/translationAge.ts', 'apps/web/src/**/*.test.{ts,tsx}'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
