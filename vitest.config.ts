/**
 * Vitest configuration.
 *
 * Kept separate from vite.config.ts so the build config is untouched: that file
 * imports `defineConfig` from "vite", which has no `test` key, and it carries
 * PWA/compression/chunking concerns irrelevant to tests.
 *
 * The domain engines under src/domain are framework-free by contract -- they
 * never import React or Supabase -- so the node environment is sufficient and
 * no jsdom dependency is needed.
 */
import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    // scripts/ is included so the OCR bake-off scorer is covered: it decides
    // which vision model we ship, and it is pure enough to test.
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'scripts/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['node_modules/**', 'dist/**', 'e2e/**'],
  },
});
