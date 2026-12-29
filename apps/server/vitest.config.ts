import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Integration tests start a disposable PostgreSQL with Testcontainers.
export default defineConfig({
  plugins: [swc.vite({ swcrc: false, module: { type: 'es6' } })],
  test: {
    name: 'server',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 30_000,
    // A busy machine has taken more than two minutes to start the database and the server.
    hookTimeout: 300_000,
  },
});
