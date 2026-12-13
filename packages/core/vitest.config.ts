import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['@weather/source', 'import', 'module', 'default'],
  },
  ssr: {
    resolve: {
      conditions: ['@weather/source', 'node', 'import', 'default'],
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
