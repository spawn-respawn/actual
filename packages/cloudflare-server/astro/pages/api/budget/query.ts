import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { executeAqlQuery } from '#server/report-query';

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const length = Number(context.request.headers.get('content-length') ?? 0);
  if (length > 1_000_000) return new Response(null, { status: 413 });
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('query' in input) ||
    !input.query ||
    typeof input.query !== 'object' ||
    Array.isArray(input.query)
  ) {
    return new Response(null, { status: 400 });
  }
  try {
    const result = await executeAqlQuery(
      DB,
      input.query as Record<string, unknown>,
    );
    return Response.json(result, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message.slice(0, 240)
        : 'Invalid AQL query';
    return Response.json({ error: message }, { status: 400 });
  }
};
