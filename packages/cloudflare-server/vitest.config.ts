import { peggyLoader } from '@actual-app/vite-plugin-peggy';
import {
  cloudflarePool,
  cloudflareTest,
  readD1Migrations,
} from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

const workers = {
  wrangler: { configPath: './wrangler.jsonc' },
  // Test the optional snapshot adapter without provisioning R2 for the Worker.
  miniflare: {
    r2Buckets: ['SNAPSHOTS'],
    bindings: {
      BUDGET_TEST_MIGRATIONS: await readD1Migrations('./migrations'),
    },
  },
};

export default defineConfig({
  plugins: [peggyLoader(), cloudflareTest(workers)],
  test: {
    pool: cloudflarePool(workers),
  },
});
