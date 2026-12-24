import type { APIRoute } from 'astro';
import { Either, Schema } from 'effect';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { TransactionReadSpec } from '#server/budget/transaction-read-spec';
import {
  InvalidTransactionRead,
  readTransactions,
} from '#server/budget/transaction-reads';

const decode = Schema.decodeUnknownEither(TransactionReadSpec, {
  onExcessProperty: 'error',
});

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const maxBytes = 1_000_000;
  const reader = context.request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  let input: unknown;
  try {
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    input = JSON.parse(text + decoder.decode());
  } catch {
    return new Response(null, { status: 400 });
  }
  // Bound the recursive condition tree before Effect decodes it (and keep
  // generated SQL below D1's bound-parameter limit).
  const where =
    input && typeof input === 'object' && 'where' in input ? input.where : null;
  const pending = [{ node: where, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item || ++nodes > 90 || item.depth > 12) {
      return new Response(null, { status: 400 });
    }
    const { node, depth } = item;
    if (
      node &&
      typeof node === 'object' &&
      'items' in node &&
      Array.isArray(node.items)
    ) {
      if (node.items.length > 90) return new Response(null, { status: 400 });
      for (const child of node.items) {
        pending.push({ node: child, depth: depth + 1 });
      }
    }
  }
  const spec = decode(input);
  if (Either.isLeft(spec)) return new Response(null, { status: 400 });
  try {
    return Response.json(
      { data: await readTransactions(DB, spec.right) },
      {
        headers: { 'Cache-Control': 'private, no-store' },
      },
    );
  } catch (error) {
    if (error instanceof InvalidTransactionRead) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
};
