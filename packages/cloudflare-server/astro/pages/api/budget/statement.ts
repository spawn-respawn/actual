import { parseStatement } from '@actual-app/core/server/transactions/import/parse-statement';
import type { ParseFileOptions } from '@actual-app/core/server/transactions/import/parse-statement';
import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { importRegisterStatement } from '#server/budget/register-statement';

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const parsing = context.url.searchParams.has('parse');
  const limit = parsing ? 3_000_000 : 750000;
  if (Number(context.request.headers.get('content-length')) > limit) {
    return new Response(null, { status: 413 });
  }
  const raw = await context.request.text();
  if (raw.length > limit) return new Response(null, { status: 413 });
  try {
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return new Response(null, { status: 400 });
    }
    if (parsing) {
      const { filename, contents, options } = body as Record<string, unknown>;
      if (
        typeof filename !== 'string' ||
        typeof contents !== 'string' ||
        contents.length > 2_000_000 ||
        !options ||
        typeof options !== 'object' ||
        Array.isArray(options)
      ) {
        return new Response(null, { status: 400 });
      }
      return Response.json(
        await parseStatement(filename, contents, options as ParseFileOptions),
        {
          headers: { 'Cache-Control': 'private, no-store' },
        },
      );
    }
    const result = await importRegisterStatement(
      DB,
      body as Record<string, unknown>,
    );
    return result
      ? Response.json(result, {
          headers: { 'Cache-Control': 'private, no-store' },
        })
      : new Response(null, { status: 400 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Revision')) {
      return new Response(null, { status: 409 });
    }
    return new Response(null, { status: 400 });
  }
};
