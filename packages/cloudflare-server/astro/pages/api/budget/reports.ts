import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';

const fields = {
  startDate: 'start_date',
  endDate: 'end_date',
  isDateStatic: 'date_static',
  dateRange: 'date_range',
  groupBy: 'group_by',
  sortBy: 'sort_by',
  balanceType: 'balance_type',
  showEmpty: 'show_empty',
  showOffBudget: 'show_offbudget',
  showHiddenCategories: 'show_hidden',
  showUncategorized: 'show_uncategorized',
  trimIntervals: 'trim_intervals',
  showTrendLines: 'show_trend_lines',
  includeCurrentInterval: 'include_current',
  graphType: 'graph_type',
  conditionsOp: 'conditions_op',
} as const;

export const GET: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return new Response(null, { status: 503 });
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return new Response(null, { status });
  const { results } = await DB.prepare(
    "SELECT record_key AS id, row_json FROM budget_records WHERE table_name = 'custom_reports' AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
  ).all<{ id: string; row_json: string }>();
  try {
    const reports = results.map(({ id, row_json }) => {
      const row = JSON.parse(row_json) as Record<string, unknown>;
      const report: Record<string, unknown> = {
        id,
        name: row.name ?? '',
        mode: row.mode,
        interval: row.interval,
        metadata: row.metadata,
      };
      for (const [key, dbKey] of Object.entries(fields)) {
        const value = row[dbKey];
        report[key] = [
          'isDateStatic',
          'showEmpty',
          'showOffBudget',
          'showHiddenCategories',
          'showUncategorized',
          'trimIntervals',
          'showTrendLines',
          'includeCurrentInterval',
        ].includes(key)
          ? value === 1 || value === true
          : value;
      }
      for (const key of ['conditions', 'selected_categories']) {
        if (typeof row[key] === 'string') {
          try {
            row[key] = JSON.parse(row[key]);
          } catch {
            /* preserve corrupt legacy data for user repair */
          }
        }
      }
      report.conditions = row.conditions ?? [];
      report.selectedCategories = row.selected_categories ?? null;
      report.balanceType ??= 'Expense';
      report.groupBy ??= 'Category';
      report.mode ??= 'total';
      report.interval ??= 'Monthly';
      report.conditionsOp ??= 'and';
      return report;
    });
    reports.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return Response.json(
      { data: reports },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return new Response(null, { status: 500 });
  }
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
    !('action' in input) ||
    !('report' in input)
  ) {
    return new Response(null, { status: 400 });
  }
  const action = input.action;
  const reportValue = input.report;
  if (action === 'delete') {
    const id =
      typeof reportValue === 'string'
        ? reportValue
        : reportValue &&
            typeof reportValue === 'object' &&
            'id' in reportValue &&
            typeof reportValue.id === 'string'
          ? reportValue.id
          : null;
    if (!id) return new Response(null, { status: 400 });
    const result = await DB.prepare(
      "UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1) WHERE table_name = 'custom_reports' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
    )
      .bind(id)
      .run();
    if (result.meta.changes) {
      await DB.prepare(
        "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
      ).run();
    }
    return new Response(null, { status: result.meta.changes ? 204 : 404 });
  }
  if (
    !reportValue ||
    typeof reportValue !== 'object' ||
    !('name' in reportValue) ||
    typeof reportValue.name !== 'string' ||
    reportValue.name.trim().length === 0 ||
    reportValue.name.length > 120
  ) {
    return new Response(null, { status: 400 });
  }
  const report = reportValue as Record<string, unknown>;
  if (action !== 'create' && action !== 'update') {
    return new Response(null, { status: 400 });
  }
  if (
    'conditionsOp' in report &&
    report.conditionsOp !== 'and' &&
    report.conditionsOp !== 'or'
  ) {
    return new Response(null, { status: 400 });
  }
  if ('conditions' in report && !Array.isArray(report.conditions)) {
    return new Response(null, { status: 400 });
  }
  const id =
    action === 'create'
      ? crypto.randomUUID()
      : 'id' in report && typeof report.id === 'string'
        ? report.id
        : null;
  if (!id) return new Response(null, { status: 400 });
  const exists = await DB.prepare(
    "SELECT 1 AS found FROM budget_records WHERE table_name = 'custom_reports' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0",
  )
    .bind(id)
    .first();
  if ((action === 'update' && !exists) || (action === 'create' && exists)) {
    return new Response(null, { status: 404 });
  }
  const prior =
    action === 'update'
      ? await DB.prepare(
          "SELECT row_json FROM budget_records WHERE table_name = 'custom_reports' AND record_key = ?",
        )
          .bind(id)
          .first<{ row_json: string }>()
      : null;
  let row: Record<string, unknown> = {};
  try {
    if (prior) row = JSON.parse(prior.row_json);
  } catch {
    return new Response(null, { status: 500 });
  }
  row.id = id;
  row.name = String(report.name).trim();
  for (const key of [
    'mode',
    'interval',
    'metadata',
    'conditions',
    'selectedCategories',
  ] as const) {
    if (key in report) {
      row[key === 'selectedCategories' ? 'selected_categories' : key] =
        report[key];
    }
  }
  for (const [key, dbKey] of Object.entries(fields)) {
    if (key in report) {
      const value = report[key];
      row[dbKey] = [
        'isDateStatic',
        'showEmpty',
        'showOffBudget',
        'showHiddenCategories',
        'showUncategorized',
        'trimIntervals',
        'showTrendLines',
        'includeCurrentInterval',
      ].includes(key)
        ? Number(value === true)
        : value;
    }
  }
  row.tombstone = 0;
  await DB.batch([
    DB.prepare(
      "INSERT OR REPLACE INTO budget_records (table_name, record_key, row_json) VALUES ('custom_reports', ?, ?)",
    ).bind(id, JSON.stringify(row)),
    DB.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'",
    ),
  ]);
  return Response.json({ id }, { status: action === 'create' ? 201 : 200 });
};
