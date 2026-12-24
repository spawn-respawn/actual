import type { APIRoute } from 'astro';
import { Either, Schema } from 'effect';

import { ownerRoute } from '#astro/owner-route';
import { readSyncNote, syncNote } from '#server/sync/sync-note';

const NoteId = Schema.String.pipe(
  Schema.maxLength(256),
  Schema.filter(id => id.trim().length > 0),
);
const decodeOperation = Schema.decodeUnknownEither(
  Schema.Struct({
    operationId: Schema.UUID,
    baseRevision: Schema.NonNegativeInt,
    id: NoteId,
    note: Schema.String.pipe(Schema.maxLength(40_000)),
  }),
);
const isNoteId = Schema.is(NoteId);

export const ALL: APIRoute = ownerRoute(async (context, DB) => {
  const headers = { 'Cache-Control': 'private, no-store' };

  switch (context.request.method) {
    case 'GET': {
      const id = context.url.searchParams.get('id');
      if (!isNoteId(id)) return new Response(null, { headers, status: 400 });
      return Response.json(await readSyncNote(DB, id), { headers });
    }
    case 'POST': {
      const operation = decodeOperation(
        await context.request.json().catch(() => null),
      );
      if (Either.isLeft(operation)) {
        return new Response(null, { headers, status: 400 });
      }
      const result = await syncNote(DB, operation.right);
      return Response.json(result, {
        headers,
        status: result.status === 'applied' ? 200 : 409,
      });
    }
    default:
      return new Response(null, {
        status: 405,
        headers: { ...headers, Allow: 'GET, POST' },
      });
  }
});
