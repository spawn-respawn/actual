import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { moveRegisterTransaction } from '#server/budget/register-maintenance';

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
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
};
