import { fileURLToPath } from 'node:url';

import cloudflare from '@astrojs/cloudflare';
import { defineConfig } from 'astro/config';

import { spaDemo, spaDemoDirectory } from './astro/spa-demo.mjs';

const showOriginalApp =
  process.env.ACTUAL_SPA_DEMO === '1' && process.argv.includes('dev');

export default defineConfig({
  srcDir: './astro',
  outDir: './dist/astro',
  output: 'server',
  session: false,
  security: { checkOrigin: true },
  server: { host: '127.0.0.1' },
  ...(showOriginalApp && {
    publicDir: spaDemoDirectory,
    vite: {
      cacheDir: './node_modules/.vite-spa-demo',
      plugins: [spaDemo()],
      server: {
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      },
    },
  }),
  adapter: cloudflare({
    configPath: './wrangler.astro.jsonc',
    imageService: 'passthrough',
    remoteBindings: false,
    persistState: {
      path:
        process.env.ACTUAL_D1_STATE ??
        fileURLToPath(new URL('./.wrangler/state', import.meta.url)),
    },
  }),
});
