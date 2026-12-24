import type { APIRoute } from 'astro';

import { ownerRoute } from '#astro/owner-route';
import { generateD1Forecast } from '#server/budget/forecast';

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return new Response(null, { status: 400 });
  }
  const args = input as Record<string, unknown>;
  try {
    return Response.json(await generateD1Forecast(DB, args), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith('Tracking budget forecasts require')
    ) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    return new Response(null, { status: 500 });
  }
});
