import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import {
  ownerConfigured,
  ownerDigest,
  sessionCookie,
} from '#astro/owner-session';
import { moveBudgetMoney, parseBudgetMove } from '#server/budget/budget-move';

function json(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const POST: APIRoute = async ({ request, cookies, url }) => {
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
  const input = parseBudgetMove(await request.json().catch(() => null));
  if (!input) {
    return json(
      {
        error:
          'expected month, distinct from and to values, and a positive amount in cents (optional for cover)',
      },
      400,
    );
  }
  const amount = await moveBudgetMoney(DB, input);
  if (!amount) {
    return json(
      { error: 'move unavailable for this budget, category, or amount' },
      409,
    );
  }
  return json({ ...input, amount }, 200);
};
