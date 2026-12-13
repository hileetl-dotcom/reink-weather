import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    conditions: ['@weather/source', 'import', 'module', 'browser', 'default'],
  },
  ssr: {
    resolve: {
      conditions: ['@weather/source', 'node', 'import', 'default'],
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
