import type { RuntimeConfig } from '#server/ops/config';

const contentSecurityPolicy = [
  "default-src 'self' blob:",
  "img-src 'self' blob: data:",
  "script-src 'self' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  'connect-src http: https:',
].join('; ');

export function applySecurityHeaders(
  response: Response,
  config: RuntimeConfig,
): Response {
  const headers = new Headers(response.headers);

  headers.set('Content-Security-Policy', contentSecurityPolicy);
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Content-Type-Options', 'nosniff');

  if (config.isProduction) {
    headers.set(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains; preload',
    );
  }

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}
