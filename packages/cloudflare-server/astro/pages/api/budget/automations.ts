import type { APIRoute } from 'astro';
import { Either, Schema } from 'effect';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  AutomationId,
  CategoryAutomation,
} from '#server/budget/budget-automation-schema';
import {
  createAutomationCleanupGroup,
  getCategoryAutomation,
  importCategoryAutomation,
  saveCategoryAutomations,
} from '#server/budget/budget-automations';

const isId = Schema.is(AutomationId);
const Request = Schema.Union(
  Schema.Struct({
    action: Schema.Literal('save'),
    entries: Schema.Array(CategoryAutomation).pipe(
      Schema.minItems(1),
      Schema.maxItems(100),
      Schema.filter(
        entries =>
          new Set(entries.map(entry => entry.id)).size === entries.length,
      ),
    ),
  }),
  Schema.Struct({ action: Schema.Literal('import'), id: AutomationId }),
  Schema.Struct({
    action: Schema.Literal('create-group'),
    name: Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(120)),
  }),
);
const decode = Schema.decodeUnknownEither(Request, {
  onExcessProperty: 'error',
});

function json(body: Record<string, unknown>, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export const ALL: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  if (context.request.method === 'GET') {
    const id = context.url.searchParams.get('id');
    if (!isId(id)) return json({ error: 'Invalid category id' }, 400);
    const data = await getCategoryAutomation(DB, id);
    return data ? json({ data }) : json({ error: 'Category not found' }, 404);
  }
  if (context.request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }
  if (Number(context.request.headers.get('content-length')) > 512_000) {
    return new Response(null, { status: 413 });
  }
  const text = await context.request.text();
  if (text.length > 512_000) return new Response(null, { status: 413 });
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return json({ error: 'Invalid automation JSON' }, 400);
  }
  const request = decode(input);
  if (Either.isLeft(request)) {
    return json({ error: 'Invalid automation definition' }, 400);
  }
  const value = request.right;
  if (value.action === 'save') {
    return (await saveCategoryAutomations(DB, value.entries))
      ? new Response(null, { status: 204 })
      : json({ error: 'Category or cleanup group not found' }, 409);
  }
  if (value.action === 'create-group') {
    const group = await createAutomationCleanupGroup(DB, value.name);
    return group
      ? json(group)
      : json({ error: 'Could not create cleanup group' }, 409);
  }
  const result = await importCategoryAutomation(DB, value.id);
  switch (result.status) {
    case 'imported':
      return json(result);
    case 'empty':
      return json(result, 422);
    case 'invalid':
      return json(result, 422);
    case 'missing':
      return json(result, 404);
    case 'changed':
    case 'alreadyImported':
      return json(result, 409);
    default: {
      const exhaustive: never = result;
      throw new Error(
        `Unexpected automation import result: ${String(exhaustive)}`,
      );
    }
  }
};
