import { readLegacyAutomationLines } from '@actual-app/core/server/budget/legacy-automation-import';
import { Either, Schema } from 'effect';

import {
  CleanupRules,
  FundingTemplates,
} from '#server/budget/budget-automation-schema';
import type {
  CategoryAutomation,
  CleanupRule,
} from '#server/budget/budget-automation-schema';
import { BudgetMutationError } from '#server/hosted-errors';

const decodeFunding = Schema.decodeUnknownEither(FundingTemplates);
const decodeCleanup = Schema.decodeUnknownEither(CleanupRules);
const settings = '{"source":"ui"}';
const decodeSettings = Schema.decodeUnknownEither(
  Schema.Struct({ source: Schema.String }),
);

type StoredAutomationJson =
  | null
  | boolean
  | number
  | string
  | StoredAutomationJson[]
  | { [key: string]: StoredAutomationJson };

function readJson(
  value: string | null,
  fallback: StoredAutomationJson,
): StoredAutomationJson | undefined {
  if (value == null) return fallback;
  try {
    return JSON.parse(value) as StoredAutomationJson;
  } catch {
    return undefined;
  }
}

export async function getCategoryAutomation(db: D1Database, id: string) {
  const row = await db
    .prepare(`SELECT goal_def, cleanup_def,
    CASE WHEN json_valid(template_settings) THEN json_extract(template_settings, '$.source') END AS source
    FROM budget_categories WHERE id = ? AND tombstone = 0`)
    .bind(id)
    .first<{
      goal_def: string | null;
      cleanup_def: string | null;
      source: string | null;
    }>();
  if (!row) return null;
  // Invalid definitions are surfaced, never silently replaced with empty arrays.
  const templates = decodeFunding(readJson(row.goal_def, []));
  const cleanup = decodeCleanup(readJson(row.cleanup_def, []));
  if (Either.isLeft(templates) || Either.isLeft(cleanup)) {
    throw new BudgetMutationError({
      kind: 'invalid',
      message: 'Invalid stored category automation',
    });
  }
  return {
    id,
    templates: templates.right,
    cleanup: cleanup.right,
    imported: row.source === 'ui',
  };
}

export async function saveCategoryAutomations(
  db: D1Database,
  entries: readonly CategoryAutomation[],
) {
  const values = JSON.stringify(entries);
  const result = await db.batch([
    db
      .prepare(`WITH edits AS (SELECT value, value ->> 'id' AS id FROM json_each(?))
      UPDATE budget_categories AS c SET
        goal_def = CASE WHEN json_array_length(edits.value, '$.templates') > 0 THEN edits.value -> 'templates' END,
        cleanup_def = CASE WHEN json_array_length(edits.value, '$.cleanup') > 0 THEN edits.value -> 'cleanup'
          WHEN json_type(edits.value, '$.cleanup') IS NULL THEN c.cleanup_def END,
        template_settings = ?
      FROM edits WHERE c.id = edits.id AND c.tombstone = 0 AND NOT EXISTS (
        SELECT 1 FROM edits input LEFT JOIN budget_categories target ON target.id = input.id AND target.tombstone = 0
        WHERE target.id IS NULL OR EXISTS (
          SELECT 1 FROM json_each(input.value, '$.cleanup') entry
          WHERE entry.value ->> 'groupId' IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM budget_records g WHERE g.table_name = 'cleanup_groups'
              AND g.record_key = entry.value ->> 'groupId' AND COALESCE(g.row_json ->> 'tombstone', 0) = 0
          )
        )
      )`)
      .bind(values, settings),
    revision(db),
  ]);
  return result[0].meta.changes === entries.length;
}

function revision(db: D1Database) {
  return db.prepare(
    "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
  );
}

export async function createAutomationCleanupGroup(
  db: D1Database,
  name: string,
) {
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'cleanup_groups', ?1, json_object('id', ?1, 'name', ?2, 'tombstone', 0)
      WHERE NOT EXISTS (SELECT 1 FROM budget_records WHERE table_name = 'cleanup_groups'
        AND lower(row_json ->> 'name') = lower(?2) AND COALESCE(row_json ->> 'tombstone', 0) = 0)`)
      .bind(id, name),
    revision(db),
  ]);
  return db
    .prepare(`SELECT record_key AS id FROM budget_records WHERE table_name = 'cleanup_groups'
    AND lower(row_json ->> 'name') = lower(?) AND COALESCE(row_json ->> 'tombstone', 0) = 0 ORDER BY record_key LIMIT 1`)
    .bind(name)
    .first<{ id: string }>();
}

export async function importCategoryAutomation(db: D1Database, id: string) {
  const row = await db
    .prepare(`SELECT c.goal_def, c.cleanup_def, c.template_settings, n.row_json ->> 'note' AS note
    FROM budget_categories c LEFT JOIN budget_records n ON n.table_name = 'notes' AND n.record_key = c.id
    WHERE c.id = ? AND c.tombstone = 0`)
    .bind(id)
    .first<{
      goal_def: string | null;
      cleanup_def: string | null;
      template_settings: string | null;
      note: string | null;
    }>();
  if (!row) return { status: 'missing' } as const;
  const settingsSource = decodeSettings(readJson(row.template_settings, null));
  if (Either.isRight(settingsSource) && settingsSource.right.source === 'ui') {
    return { status: 'alreadyImported' } as const;
  }
  if ((row.note?.length ?? 0) > 40000) {
    return { status: 'invalid', lines: [] } as const;
  }
  const { funding, cleanup, invalidLines } = readLegacyAutomationLines(
    row.note ?? '',
  );
  const templates = decodeFunding(
    funding.length ? funding : readJson(row.goal_def, []),
  );
  if (
    invalidLines.length ||
    Either.isLeft(templates) ||
    cleanup.some(rule => rule.role === 'overspend' && !rule.name)
  ) {
    return { status: 'invalid', lines: invalidLines } as const;
  }
  if (!funding.length && !cleanup.length && !row.goal_def && !row.cleanup_def) {
    return { status: 'empty' } as const;
  }
  const groups = await db
    .prepare(`SELECT record_key AS id, row_json ->> 'name' AS name FROM budget_records
    WHERE table_name = 'cleanup_groups' AND COALESCE(row_json ->> 'tombstone', 0) = 0 ORDER BY record_key`)
    .all<{ id: string; name: string }>();
  const byName = new Map(
    groups.results.map(group => [group.name.toLowerCase(), group.id]),
  );
  const newGroups: Array<{ id: string; name: string }> = [];
  const rules: unknown = cleanup.length
    ? cleanup.map(rule => {
        const name = rule.name;
        let groupId = name ? (byName.get(name.toLowerCase()) ?? null) : null;
        if (name && !groupId) {
          groupId = crypto.randomUUID();
          byName.set(name.toLowerCase(), groupId);
          newGroups.push({ name, id: groupId });
        }
        return {
          role: rule.role,
          groupId,
          ...(rule.role === 'sink' ? { weight: rule.weight ?? 1 } : {}),
        };
      })
    : readJson(row.cleanup_def, []);
  const decodedRules = decodeCleanup(rules);
  if (Either.isLeft(decodedRules)) {
    return { status: 'invalid', lines: [] } as const;
  }
  const cleanupRules: readonly CleanupRule[] = decodedRules.right;
  const unchanged = `c.id = ?1 AND c.tombstone = 0 AND c.template_settings IS ?2
    AND c.goal_def IS ?3 AND c.cleanup_def IS ?4 AND (SELECT row_json ->> 'note' FROM budget_records WHERE table_name = 'notes' AND record_key = c.id) IS ?5`;
  const original = [
    id,
    row.template_settings,
    row.goal_def,
    row.cleanup_def,
    row.note,
  ];
  const result = await db.batch([
    db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'cleanup_groups', groups.value ->> 'id', json_set(groups.value, '$.tombstone', 0)
      FROM json_each(?6) groups WHERE EXISTS (SELECT 1 FROM budget_categories c WHERE ${unchanged})`)
      .bind(...original, JSON.stringify(newGroups)),
    db
      .prepare(
        `UPDATE budget_categories AS c SET goal_def = ?6, cleanup_def = ?7, template_settings = ?8 WHERE ${unchanged}`,
      )
      .bind(
        ...original,
        JSON.stringify(templates.right),
        JSON.stringify(cleanupRules),
        settings,
      ),
    revision(db),
  ]);
  return result[1].meta.changes
    ? ({
        status: 'imported',
        data: {
          id,
          templates: templates.right,
          cleanup: cleanupRules,
          imported: true,
        },
      } as const)
    : ({ status: 'changed' } as const);
}
