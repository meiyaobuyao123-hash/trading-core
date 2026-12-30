import { defineConfig } from 'vitest/config';
export default defineConfig({ test: {
  include: ['packages/core/test/**/*.test.ts','packages/ui/test/**/*.test.ts'],
  coverage: { provider: 'v8', include: ['packages/core/src/**/*.ts'],
    exclude: ['packages/core/src/types.ts'], reporter: ['text', 'json-summary', 'html'],
    thresholds: { lines: 90, branches: 85 } }
} });
