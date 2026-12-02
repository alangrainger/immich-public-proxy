// ESLint flat config (ESLint 9+), replacing .eslintrc and .eslintignore.
// neostandard is the maintained successor to eslint-config-standard; with
// `ts: true` it brings typescript-eslint's parser for .ts/.tsx.
import js from '@eslint/js'
import neostandard from 'neostandard'
import tseslint from 'typescript-eslint'

export default [
  // TypeScript sources only, as the old `--ext .ts,.tsx` did: plain JS here is
  // build output, tsc's browser bundles or vendored libraries (PhotoSwipe,
  // thumbhash), none of it ours to lint.
  { ignores: ['**/dist/**', '**/node_modules/**', '**/*.js', '**/*.mjs', '**/*.cjs'] },

  // noJsx: eslint-config-standard had no JSX style rules, so neither do we
  ...neostandard({ ts: true, noJsx: true }),
  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      'no-new': 'off',
      'no-unused-vars': 'off',
      'no-prototype-builtins': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-empty-function': 'off'
    }
  }
]
