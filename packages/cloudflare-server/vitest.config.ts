import {
  cloudflarePool,
  cloudflareTest,
} from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

const workers = {
  wrangler: { configPath: './wrangler.jsonc' },
  // Test the optional snapshot adapter without provisioning R2 for the Worker.
  miniflare: { r2Buckets: ['SNAPSHOTS'] },
};

export default defineConfig({
  plugins: [cloudflareTest(workers)],
  test: {
    pool: cloudflarePool(workers),
  },
});
