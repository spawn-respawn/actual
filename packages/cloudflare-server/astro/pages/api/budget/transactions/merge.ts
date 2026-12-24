import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { mergeRegisterTransactions } from '#server/budget/register-maintenance';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return new Response(null, { status: 400 });
  }
  try {
    const id = await mergeRegisterTransactions(
      DB,
      (input as { ids?: unknown }).ids,
    );
    return Response.json({ id });
  } catch (error) {
    if (
      error instanceof Error &&
      /^(Merging |One of |Cannot merge |Transaction )/.test(error.message)
    ) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    return new Response(null, { status: 500 });
  }
});
