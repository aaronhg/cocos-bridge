// Lint for one thing the tests can't see: they run on a new Node, main.js also on the 14.16 inside Cocos 3.5.2.
// Style is not linted.
import n from 'eslint-plugin-n';
import esx from 'eslint-plugin-es-x';

const version = '14.16.0';

// `aggressive` goes by the name of a method, and these share theirs with arrays: .map, .filter
const es2020 = Object.entries(esx.configs['flat/restrict-to-es2020'].rules).filter(([name]) => !name.startsWith('es-x/no-iterator-prototype-'));

export default [
  { ignores: ['node_modules/'] },
  {
    files: ['main.js', 'i18n/*.js'],
    plugins: { n, 'es-x': esx },
    // `aggressive`: methods too (.at, .replaceAll), whatever they are called on
    settings: { 'es-x': { aggressive: true } },
    languageOptions: {
      ecmaVersion: 2020, sourceType: 'commonjs',
      // No `cc` here: the bridge stays out of the engine, where 3.5 and 3.8 differ.
      globals: { Editor: 'readonly', require: 'readonly', module: 'writable', exports: 'writable', __dirname: 'readonly', process: 'readonly', console: 'readonly', Buffer: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
    },
    rules: {
      ...Object.fromEntries(es2020),
      'n/no-unsupported-features/node-builtins': ['error', { version, allowExperimental: false }],
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    },
  },
];
