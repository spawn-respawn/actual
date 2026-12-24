import type { APIContext } from 'astro';

import { MIN_OWNER_TOKEN_LENGTH } from '#server/ops/config';

import type { bindings } from './bindings';

export const sessionCookie = 'actual-d1-owner';

export function ownerConfigured(env: typeof bindings) {
  return Boolean(
    env.DB &&
    env.SINGLE_USER_TOKEN &&
    (env.ENVIRONMENT === 'development' ||
      env.SINGLE_USER_TOKEN.length >= MIN_OWNER_TOKEN_LENGTH),
  );
}

export async function authorizeOwner(
  { request, cookies, url }: Pick<APIContext, 'request' | 'cookies' | 'url'>,
  token: string,
) {
  if (request.headers.get('Authorization') === `Bearer ${token}`) return 200;
  if (cookies.get(sessionCookie)?.value !== (await ownerDigest(token))) {
    return 401;
  }
  if (
    request.method !== 'GET' &&
    request.headers.get('Origin') !== url.origin
  ) {
    return 403;
  }
  return 200;
}

export async function ownerDigest(token: string) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`actual-d1-owner:${token}`),
  );
  return Array.from(new Uint8Array(bytes), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
