import type { APIRoute } from 'astro';
import { Schema } from 'effect';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { runD1Query } from '#server/effect-d1';
import {
  replicaByteLimit,
  replicaRowLimit,
  replicaTables,
} from '#server/files/replica-format';

const isRevision = Schema.is(
  Schema.Struct({ revision: Schema.NonNegativeInt }),
);
const isColumn = Schema.is(
  Schema.Struct({ name: Schema.String, type: Schema.String }),
);

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503, headers });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status, headers });

  const since = context.url.searchParams.get('since');
  if (since !== null) {
    const [current] = await runD1Query<{ revision: number }>(
      DB,
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    );
    if (current && String(current.revision) === since) {
      return new Response(null, { status: 204, headers });
    }
  }
  // One D1 batch gives all six tables and their revision a consistent view.
  // The table names are constants; no request input is used as SQL.
  const [revisionResult, ...tables] = await DB.batch([
    DB.prepare(
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    ),
    ...replicaTables.flatMap(name => [
      DB.prepare(`PRAGMA table_info("${name}")`),
      DB.prepare(`SELECT * FROM "${name}" LIMIT ${replicaRowLimit + 1}`),
    ]),
  ]);
  const revisionRow = revisionResult.results[0];
  if (!isRevision(revisionRow)) {
    return new Response(null, { status: 503, headers });
  }
  const { revision } = revisionRow;
  const data = [];
  for (const [index, name] of replicaTables.entries()) {
    const columns = tables[index * 2].results;
    if (!columns.every(isColumn)) {
      return new Response(null, { status: 503, headers });
    }
    data.push({
      name,
      columns: columns.map(({ name, type }) => ({ name, type })),
      rows: tables[index * 2 + 1].results,
    });
  }
  if (data.some(table => table.rows.length > replicaRowLimit)) {
    return new Response(null, { status: 413, headers });
  }
  const body = new TextEncoder().encode(
    JSON.stringify({ version: 1, revision, tables: data }),
  );
  if (body.byteLength > replicaByteLimit) {
    return new Response(null, { status: 413, headers });
  }
  return new Response(body, {
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
};
