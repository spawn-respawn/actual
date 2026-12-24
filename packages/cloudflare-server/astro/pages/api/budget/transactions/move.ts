import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { moveRegisterTransaction } from '#server/budget/register-maintenance';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return new Response(null, { status: 400 });
  }
  try {
    await moveRegisterTransaction(DB, input as Record<string, unknown>);
    return Response.json({ ok: true });
  } catch (error) {
    if (
      error instanceof Error &&
      /^(Invalid transaction move|Transaction |Account |Transaction not found)/.test(
        error.message,
      )
    ) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    return new Response(null, { status: 500 });
  }
});
