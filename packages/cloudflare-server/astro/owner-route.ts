import type { APIContext, APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

export const ownerHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
} as const;

export function json(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
) {
  return Response.json(body, {
    status,
    headers: headers ? { ...ownerHeaders, ...headers } : ownerHeaders,
  });
}

export async function withOwner(
  context: Pick<APIContext, 'request' | 'cookies' | 'url'>,
  handler: (database: D1Database) => Response | Promise<Response>,
): Promise<Response> {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return json({ error: 'server is not configured' }, 503);
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) {
    return json(
      { error: status === 401 ? 'unauthorized' : 'invalid request origin' },
      status,
    );
  }
  return handler(DB);
}

export function ownerRoute(
  handler: (
    context: APIContext,
    database: D1Database,
  ) => Response | Promise<Response>,
): APIRoute {
  return context => withOwner(context, database => handler(context, database));
}
