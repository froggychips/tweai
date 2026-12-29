// Flat config for ESLint 9.x. WebExtensions globals + browser env.
// Intentionally lenient rules: the goal is to catch typos and obvious bugs, not to rewrite
// the whole codebase. Style issues go through prettier.

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      '*.zip',
      'tweai-mcp-server/**',
      'docs/**',
      '_locales/**',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        // WebExtensions
        chrome: 'readonly',
        browser: 'readonly',
        // Browser
        window: 'readonly',
        document: 'readonly',
        navigation: 'readonly',
        location: 'readonly',
        localStorage: 'readonly',
        history: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        Promise: 'readonly',
        Map: 'readonly',
        Set: 'readonly',
        Boolean: 'readonly',
        Number: 'readonly',
        String: 'readonly',
        Object: 'readonly',
        Array: 'readonly',
        Math: 'readonly',
        Date: 'readonly',
        JSON: 'readonly',
        RegExp: 'readonly',
        Error: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        MutationObserver: 'readonly',
        IntersectionObserver: 'readonly',
        InputEvent: 'readonly',
        ClipboardEvent: 'readonly',
        DataTransfer: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        HTMLElement: 'readonly',
        HTMLImageElement: 'readonly',
        Blob: 'readonly',
        navigator: 'readonly',
        alert: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        getComputedStyle: 'readonly',
        requestAnimationFrame: 'readonly',
        addEventListener: 'readonly',
        // own globals (shared between content scripts in same isolated world)
        TTASelectors: 'writable',
        TTALogger: 'writable',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
      'no-cond-assign': ['error', 'except-parens'],
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
    },
  },
  {
    // Build/tools/tests — Node environment, ES modules
    files: ['tools/**/*.mjs', '*.mjs', 'eslint.config.js', 'tests/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        structuredClone: 'readonly',
        TextEncoder: 'readonly',
        ReadableStream: 'readonly',
      },
    },
  },
  {
    // Playwright: callbacks passed to sw.evaluate() run inside background.js
    files: ['tests/e2e/**/*.mjs'],
    languageOptions: {
      globals: { handlers: 'readonly' },
    },
  },
];
