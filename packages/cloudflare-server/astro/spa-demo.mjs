import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const build = new URL('../../desktop-client/build/', import.meta.url);

export const spaDemoDirectory = fileURLToPath(build);

export function spaDemo() {
  const indexUrl = new URL('index.html', build);
  let html;
  try {
    html = readFileSync(indexUrl);
  } catch (cause) {
    throw new Error(
      'Build the Actual browser app before starting the SPA demo.',
      { cause },
    );
  }

  return {
    name: 'actual-spa-demo',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '/').split('?')[0];
        // Leave the Astro API and asset requests to their own handlers.
        if (
          (request.method !== 'GET' && request.method !== 'HEAD') ||
          !request.headers.accept?.includes('text/html') ||
          path === '/api' ||
          path.startsWith('/api/') ||
          path.split('/').at(-1)?.includes('.')
        ) {
          next();
          return;
        }
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(request.method === 'HEAD' ? undefined : html);
      });
    },
  };
}
