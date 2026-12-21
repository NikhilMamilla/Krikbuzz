import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: { alias: { '@krikbuzz/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) } },
  test: { globalSetup: ['./test/global-setup.ts'], testTimeout: 20000, hookTimeout: 30000, fileParallelism: false },
});
