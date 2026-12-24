import {
  access,
  appendFile,
  copyFile,
  mkdtemp,
  readdir,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { peggyLoader } from '@actual-app/vite-plugin-peggy';
import cloudflare from '@astrojs/cloudflare';
import { defineConfig } from 'astro/config';
import { Config, Effect } from 'effect';

import { spaDemo, spaDemoDirectory } from './astro/spa-demo.mjs';

const enabled = name =>
  Config.string(name).pipe(
    Config.withDefault('0'),
    Config.map(value => value === '1'),
  );
const { wranglerConfig, serveSpaBuild, spaDemoEnabled, d1State } =
  Effect.runSync(
    Config.all({
      wranglerConfig: Config.string('ACTUAL_ASTRO_WRANGLER_CONFIG').pipe(
        Config.withDefault('./wrangler.astro.jsonc'),
      ),
      serveSpaBuild: enabled('ACTUAL_ASTRO_SPA'),
      spaDemoEnabled: enabled('ACTUAL_SPA_DEMO'),
      d1State: Config.string('ACTUAL_D1_STATE').pipe(
        Config.withDefault(
          fileURLToPath(new URL('./.wrangler/state', import.meta.url)),
        ),
      ),
    }),
  );
const hostedPreview =
  wranglerConfig.endsWith('/wrangler.astro-preview.jsonc') ||
  wranglerConfig === 'wrangler.astro-preview.jsonc';
const showOriginalApp = spaDemoEnabled && process.argv.includes('dev');

if (serveSpaBuild) {
  try {
    await access(
      new URL('../desktop-client/build/index.html', import.meta.url),
    );
  } catch (cause) {
    throw new Error(
      'Run npm run build:browser before building the Astro SPA.',
      { cause },
    );
  }
}

async function removeSourceMaps(directory) {
  let entries;
  try {
    entries = await readdir(directory, {
      recursive: true,
      withFileTypes: true,
    });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  await Promise.all(
    entries
      .filter(entry => entry.isFile() && entry.name.endsWith('.map'))
      .map(entry =>
        rm(join(entry.parentPath ?? entry.path, entry.name), { force: true }),
      ),
  );
}

let devCacheDir;

const isolateDevCache = {
  name: 'actual-isolate-dev-cache',
  hooks: {
    'astro:config:setup': async ({ command, updateConfig }) => {
      if (command !== 'dev') return;
      // Parallel Worker runners must not replace each other's optimized chunks.
      devCacheDir ??= await mkdtemp(join(tmpdir(), 'actual-astro-vite-'));
      updateConfig({ vite: { cacheDir: devCacheDir } });
    },
    'astro:server:done': async () => {
      if (devCacheDir) await rm(devCacheDir, { recursive: true, force: true });
      devCacheDir = undefined;
    },
  },
};

export default defineConfig({
  srcDir: './astro',
  outDir: './dist/astro',
  output: 'server',
  session: false,
  security: { checkOrigin: true },
  server: { host: '127.0.0.1' },
  ...((showOriginalApp || serveSpaBuild) && { publicDir: spaDemoDirectory }),
  integrations: [
    isolateDevCache,
    ...(serveSpaBuild
      ? [
          {
            name: 'actual-spa-build',
            hooks: {
              'astro:build:done': async ({ dir }) => {
                // The browser build targets static hosts too. Its catch-all
                // _redirects would swallow API requests and missing assets here.
                await rm(new URL('./_redirects', dir), { force: true });
                if (hostedPreview) {
                  await copyFile(
                    new URL('./astro/retire-demo-worker.js', import.meta.url),
                    new URL('./sw.js', dir),
                  );
                  await appendFile(
                    new URL('./_headers', dir),
                    '\n/sw.js\n  Cache-Control: no-store\n',
                  );
                }
                await Promise.all([
                  removeSourceMaps(fileURLToPath(dir)),
                  removeSourceMaps(fileURLToPath(new URL('../server/', dir))),
                ]);
              },
            },
          },
        ]
      : []),
  ],
  vite: {
    define: {
      'import.meta.env.ACTUAL_ASTRO_SPA': JSON.stringify(serveSpaBuild),
    },
    plugins: [peggyLoader(), ...(showOriginalApp ? [spaDemo()] : [])],
    ...((showOriginalApp || serveSpaBuild) && {
      server: {
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      },
    }),
  },
  adapter: cloudflare({
    configPath: wranglerConfig,
    imageService: 'passthrough',
    remoteBindings: false,
    inspectorPort: false,
    persistState: { path: d1State },
  }),
});
