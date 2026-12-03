import type { MiddlewareHandler } from 'astro';
// The Worker runtime provides this virtual module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:workers';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';

export const onRequest: MiddlewareHandler = async (
  { request, url, cookies, redirect },
  next,
) => {
  if (!import.meta.env.ACTUAL_ASTRO_SPA) return next();

  // Only document navigations get the React shell. API routes and asset
  // requests must retain their own status codes and content types.
  const path = url.pathname;
  const firstSegment = path.split('/')[1];
  const hosted = bindings.ENVIRONMENT === 'production';
  if (hosted && (path === '/' || path === '/index.html')) {
    return redirect('/d1/budget', 303);
  }
  // Keep the owner's existing Astro sign-in and ledger month URLs reachable.
  if (/^\/budget\/\d{4}-\d{2}\/?$/.test(path)) return next();
  if (firstSegment === 'd1') {
    const token = bindings.SINGLE_USER_TOKEN;
    if (!token || !ownerConfigured(bindings)) {
      return new Response('Budget server not configured', { status: 503 });
    }
    if (cookies.get(sessionCookie)?.value !== (await ownerDigest(token))) {
      const month = new Date().toISOString().slice(0, 7);
      return redirect(
        `/budget/${month}?${new URLSearchParams({ open: 'd1', returnTo: path + url.search })}`,
        303,
      );
    }
  }
  if (
    (request.method !== 'GET' && request.method !== 'HEAD') ||
    !request.headers.get('Accept')?.includes('text/html') ||
    ['api', 'static', 'data', 'archived', 'kcab', 'ts', '_astro'].includes(
      firstSegment,
    ) ||
    path.split('/').some(segment => segment.includes('.'))
  ) {
    return next();
  }

  if (hosted && firstSegment !== 'd1') {
    return redirect('/d1/budget', 303);
  }

  const assets: { ASSETS?: Fetcher } = env;
  if (!assets.ASSETS) {
    return new Response('Browser assets unavailable', { status: 503 });
  }

  const shell = await assets.ASSETS.fetch(
    new URL(hosted ? '/index.html' : '/', url),
    {
      method: request.method,
    },
  );
  if (!shell.ok) {
    return new Response('Browser assets unavailable', { status: 503 });
  }
  const headers = new Headers(shell.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(shell.body, { headers });
};
