import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/modules/**/domain/**/*.ts',
        'src/modules/fraud-checks/handlers/**/*.ts',
        'src/common/{money,cairo-date}.ts',
      ],
      exclude: ['**/*.spec.ts', '**/*.test.ts', '**/*.e2e-spec.ts', '**/*.d.ts'],
      reporter: ['text', 'html', 'json-summary'],
      reportOnFailure: true,
      thresholds: { lines: 70 },
    },
  },
});
