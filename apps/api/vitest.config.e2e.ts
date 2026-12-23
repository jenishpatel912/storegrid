import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // All files share one test database: run them one after another, so one file's cleanup
    // never empties tables another file is using.
    fileParallelism: false,
  },
});
