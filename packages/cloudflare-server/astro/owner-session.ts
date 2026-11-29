import type { bindings } from './bindings';

export const sessionCookie = 'actual-d1-owner';

export function ownerConfigured(env: typeof bindings) {
  return Boolean(
    env.DB &&
    env.SINGLE_USER_TOKEN &&
    (env.ENVIRONMENT === 'development' || env.SINGLE_USER_TOKEN.length >= 32),
  );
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
