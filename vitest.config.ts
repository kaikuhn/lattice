import { defineConfig } from 'vitest/config';

const gnome = new URL('./test/stubs/gnome.ts', import.meta.url).pathname;

export default defineConfig({
    resolve: {
        alias: [
            { find: /^gi:\/\/.*$/, replacement: gnome },
            { find: /^resource:\/\/\/org\/gnome\/shell\/.*$/, replacement: gnome },
        ],
    },
    test: {
        include: ['test/**/*.test.ts'],
        setupFiles: ['test/setup.ts'],
    },
});
