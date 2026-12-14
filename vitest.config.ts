import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@chat-engine': resolve(__dirname, 'src/chat-engine'),
      '@main': resolve(__dirname, 'src/main'),
      '@renderer': resolve(__dirname, 'src/renderer'),
    },
  },
  test: {
    environment: 'node',
    pool: 'forks',
    maxWorkers: 4,
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 15_000,
  },
});
