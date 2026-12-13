import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['@weather/source'],
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
