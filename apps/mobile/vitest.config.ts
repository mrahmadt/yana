import { defineConfig } from 'vitest/config';

// The app's rules that need no phone.
export default defineConfig({
  test: { name: 'mobile', environment: 'node', include: ['src/**/*.test.ts'] },
});
