import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import { moveScheduleOrder } from '#server/budget/register-maintenance';
import {
  changeScheduleOccurrence,
  postOneTimeSchedule,
  previewScheduleDates,
  saveSchedule,
} from '#server/budget/schedule-post';

export const PATCH: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });

  const input: unknown = await context.request.json().catch(() => null);
  if (!input || typeof input !== 'object') {
    return new Response(null, { status: 400 });
  }
  if (!('action' in input)) {
    const id =
      'id' in input && typeof input.id === 'string' ? input.id : undefined;
    const saved = await saveSchedule(DB, input as Record<string, unknown>, id);
    return saved
      ? Response.json({ id: saved }, { status: id ? 200 : 201 })
      : new Response(null, { status: 400 });
  }
  if (
    !('id' in input) ||
    typeof input.id !== 'string' ||
    !input.id ||
    input.id.length > 256 ||
    (input.action !== 'complete' &&
      input.action !== 'delete' &&
      input.action !== 'post-transaction' &&
      input.action !== 'post-transaction-today' &&
      input.action !== 'restart' &&
      input.action !== 'skip' &&
      input.action !== 'move')
  ) {
    return new Response(null, { status: 400 });
  }
  if (input.action === 'move') {
    const targetId =
      'targetId' in input &&
      (typeof input.targetId === 'string' || input.targetId === null)
        ? input.targetId
        : null;
    return new Response(null, {
      status: (await moveScheduleOrder(DB, input.id, targetId)) ? 204 : 409,
    });
  }
  if (input.action === 'skip' || input.action === 'restart') {
    return new Response(null, {
      status: (await changeScheduleOccurrence(DB, input.id, input.action))
        ? 204
        : 409,
    });
  }
  if (
    input.action === 'post-transaction' ||
    input.action === 'post-transaction-today'
  ) {
    return new Response(null, {
      status: (await postOneTimeSchedule(
        DB,
        input.id,
        new Date(),
        false,
        input.action === 'post-transaction-today',
      ))
        ? 204
        : 409,
    });
  }
  const [, , updated] = await DB.batch([
    DB.prepare(`UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1)
      WHERE ?1 = 'delete' AND table_name = 'rules' AND record_key = (
        SELECT json_extract(row_json, '$.rule') FROM budget_records
        WHERE table_name = 'schedules' AND record_key = ?2 AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0
      ) AND NOT EXISTS (
        SELECT 1 FROM budget_records AS other
        WHERE other.table_name = 'schedules' AND other.record_key != ?2
          AND coalesce(json_extract(other.row_json, '$.tombstone'), 0) = 0
          AND json_extract(other.row_json, '$.rule') = budget_records.record_key
      )`).bind(input.action, input.id),
    DB.prepare(`UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1)
      WHERE ?1 = 'delete' AND table_name IN ('schedules_next_date', 'schedules_json_paths')
        AND json_extract(row_json, '$.schedule_id') = ?2
        AND EXISTS (SELECT 1 FROM budget_records WHERE table_name = 'schedules' AND record_key = ?2
          AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0)`).bind(
      input.action,
      input.id,
    ),
    DB.prepare(`UPDATE budget_records
      SET row_json = json_set(row_json, CASE WHEN ?1 = 'delete' THEN '$.tombstone' ELSE '$.completed' END, 1)
      WHERE table_name = 'schedules' AND record_key = ?2 AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0`).bind(
      input.action,
      input.id,
    ),
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() = 1",
    ),
  ]);
  return new Response(null, { status: updated.meta.changes ? 204 : 404 });
};

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const input: unknown = await context.request.json().catch(() => null);
  if (
    !input ||
    typeof input !== 'object' ||
    !('config' in input) ||
    !('count' in input)
  ) {
    return new Response(null, { status: 400 });
  }
  const dates = previewScheduleDates(input.config, input.count);
  return dates
    ? Response.json({ result: dates })
    : new Response(null, { status: 400 });
};

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });

  const { results } = await DB.prepare(`
    WITH schedule_rows AS (
      SELECT s.record_key AS id, s.row_json AS schedule, r.row_json AS rule,
        CASE WHEN json_extract(n.row_json, '$.local_next_date_ts') = json_extract(n.row_json, '$.base_next_date_ts')
          THEN json_extract(n.row_json, '$.local_next_date') ELSE json_extract(n.row_json, '$.base_next_date') END AS next_date
      FROM budget_records AS s
      JOIN budget_records AS r ON r.table_name = 'rules' AND r.record_key = json_extract(s.row_json, '$.rule')
      LEFT JOIN budget_records AS n ON n.table_name = 'schedules_next_date'
        AND json_extract(n.row_json, '$.schedule_id') = s.record_key
        AND coalesce(json_extract(n.row_json, '$.tombstone'), 0) = 0
      WHERE s.table_name = 'schedules'
        AND coalesce(json_extract(s.row_json, '$.tombstone'), 0) = 0
        AND coalesce(json_extract(r.row_json, '$.tombstone'), 0) = 0
    )
    SELECT id, schedule, rule, next_date,
      EXISTS (SELECT 1 FROM budget_transactions t
        WHERE t.schedule = schedule_rows.id AND t.date >= schedule_rows.next_date
          AND t.tombstone = 0 AND t.pending = 0) AS has_transaction
    FROM schedule_rows ORDER BY coalesce(json_extract(schedule, '$.completed'), 0), next_date, id
  `).all<{
    id: string;
    schedule: string;
    rule: string;
    next_date: number | null;
    has_transaction: number;
  }>();

  return Response.json(
    { data: results },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
};
