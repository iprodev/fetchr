// @ts-check

import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        ignores: ["build/", ".svelte-kit/"],
    },
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-unused-vars": ["error", {
                argsIgnorePattern: "^_",
                varsIgnorePattern: "^_",
            }],
        },
    },
    {
        // end-to-end tests run in node and hand functions to the browser
        // and its service worker
        files: ["tests/**/*.mjs"],
        languageOptions: {
            globals: { ...globals.node, ...globals.browser, ...globals.serviceworker },
        },
    },
);
