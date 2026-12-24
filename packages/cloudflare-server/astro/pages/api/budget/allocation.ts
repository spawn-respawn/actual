import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';
import {
  parseAllocationEdit,
  setBudgetAllocation,
} from '#server/budget/budget-allocation';

function json(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const PUT: APIRoute = async ({ request, cookies, url }) => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!ownerConfigured(bindings) || !DB || !SINGLE_USER_TOKEN) {
    return json({ error: 'server is not configured' }, 503);
  }
  if (request.headers.get('Authorization') !== `Bearer ${SINGLE_USER_TOKEN}`) {
    const session = cookies.get(sessionCookie)?.value;
    if (!session || session !== (await ownerDigest(SINGLE_USER_TOKEN))) {
      return json({ error: 'unauthorized' }, 401);
    }
    if (request.headers.get('Origin') !== url.origin) {
      return json({ error: 'invalid request origin' }, 403);
    }
  }
  const input = parseAllocationEdit(await request.json().catch(() => null));
  if (!input) {
    return json(
      {
        error: 'expected month, category, mode, and an integer amount in cents',
      },
      400,
    );
  }
  if (!(await setBudgetAllocation(DB, input))) {
    return json(
      {
        error: 'category is unavailable for allocation or budget mode changed',
      },
      409,
    );
  }
  return json(input, 200);
};
