import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// The plugin reads wrangler.jsonc so bindings and deployment metadata have one
// source of truth in development, tests, builds, and deployment.
export default defineConfig({
  plugins: [cloudflare()],
});
