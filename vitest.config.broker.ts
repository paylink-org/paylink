import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    globals: true,
    include: ['test/**/*.compose-spec.ts'],
    hookTimeout: 600000,
    testTimeout: 120000,
  },
});
