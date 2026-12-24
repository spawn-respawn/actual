import { renameTagInNotes } from '@actual-app/core/shared/tags';

type Tag = {
  id: string;
  tag: string;
  color?: string | null;
  description?: string | null;
  hidden?: boolean | number;
  tombstone?: boolean | number;
};

async function readTags(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT record_key AS id, row_json FROM budget_records WHERE table_name = 'tags'`,
    )
    .all<{ id: string; row_json: string }>();
  try {
    return results.map(({ id, row_json }) => ({
      ...(JSON.parse(row_json) as Tag),
      id,
    }));
  } catch (cause) {
    throw new Error('Could not read saved tags', { cause });
  }
}

export async function listTags(db: D1Database) {
  const tags = await readTags(db);
  const order = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  return tags
    .filter(tag => !tag.tombstone)
    .map(tag => ({ ...tag, hidden: Boolean(tag.hidden) }))
    .sort((a, b) => order.compare(a.tag, b.tag));
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 128 && /^[^#\s]+$/.test(value)
  );
}

export async function changeTags(
  db: D1Database,
  body: Record<string, unknown>,
) {
  const { action, id, ids, hidden, color, description } = body;
  const name = typeof body.tag === 'string' ? body.tag.trim() : null;
  const revision = await db
    .prepare("SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'")
    .first<number>('revision');
  if (revision === null) return { status: 409 };
  const tags = await readTags(db);
  const active = tags.filter(tag => !tag.tombstone);
  let rows: Tag[];
  let result: unknown;
  const statements: D1PreparedStatement[] = [];
  switch (action) {
    case 'create': {
      if (!validName(name)) return { status: 400 };
      const current = tags.find(tag => tag.tag === name);
      if (current && !current.tombstone) {
        return { status: 200, result: current };
      }
      rows = [{ id: current?.id ?? crypto.randomUUID(), tag: name }];
      result = rows[0];
      break;
    }
    case 'update':
    case 'rename': {
      const current = active.find(tag => tag.id === id);
      if (!current) return { status: 404 };
      if (action === 'rename') {
        if (!validName(name)) return { status: 400 };
        if (current.tag === name) return { status: 200, result: current.id };
        if (tags.some(tag => tag.tag === name)) return { status: 409 };
        const { results } = await db
          .prepare(`SELECT id, notes FROM budget_transactions
          WHERE tombstone = 0 AND instr(notes, '#' || ?) > 0 LIMIT 2001`)
          .bind(current.tag)
          .all<{ id: string; notes: string }>();
        if (results.length > 2000) return { status: 413 };
        const updated = results.flatMap(row => {
          const notes = renameTagInNotes(row.notes, current.tag, name);
          return row.notes === notes ? [] : [{ id: row.id, notes }];
        });
        const payload = JSON.stringify(updated);
        if (payload.length > 500000) return { status: 413 };
        statements.push(
          db
            .prepare(`UPDATE budget_transactions SET notes = json_extract(j.value, '$.notes')
          FROM json_each(?1) j WHERE budget_transactions.id = json_extract(j.value, '$.id')
          AND EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)`)
            .bind(payload, revision),
        );
        rows = [{ ...current, tag: name }];
        result = current.id;
      } else {
        rows = [{ ...current }];
        result = rows[0];
      }
      break;
    }
    case 'delete':
    case 'visibility': {
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 1000 ||
        ids.some(id => typeof id !== 'string' || !id || id.length > 256) ||
        (action === 'visibility' && typeof hidden !== 'boolean')
      ) {
        return { status: 400 };
      }
      const targets = new Set(ids);
      rows = active
        .filter(row => targets.has(row.id))
        .map(row => ({
          ...row,
          ...(action === 'delete'
            ? { tombstone: true }
            : { hidden: Boolean(hidden) }),
        }));
      if (rows.length !== targets.size) return { status: 404 };
      result = ids;
      break;
    }
    case 'discover': {
      const { results } = await db
        .prepare(
          `SELECT notes FROM budget_transactions WHERE tombstone = 0 AND instr(notes, '#') > 0 LIMIT 5001`,
        )
        .all<{ notes: string }>();
      if (results.length > 5000) return { status: 413 };
      const byName = new Map(tags.map(tag => [tag.tag, tag]));
      const seen = new Set(active.map(tag => tag.tag));
      rows = [];
      for (const row of results) {
        for (const [, tag] of row.notes.matchAll(/(?<!#)#([^#\s]+)/g)) {
          if (!seen.has(tag) && validName(tag)) {
            seen.add(tag);
            rows.push({ id: byName.get(tag)?.id ?? crypto.randomUUID(), tag });
          }
        }
        if (rows.length > 1000) return { status: 413 };
      }
      if (!rows.length) return { status: 200, result: await listTags(db) };
      break;
    }
    default:
      return { status: 400 };
  }
  if (action === 'create' || action === 'update') {
    if (
      color !== undefined &&
      color !== null &&
      (typeof color !== 'string' || color.length > 64)
    ) {
      return { status: 400 };
    }
    if (
      description !== undefined &&
      description !== null &&
      (typeof description !== 'string' || description.length > 500)
    ) {
      return { status: 400 };
    }
    if (hidden !== undefined && typeof hidden !== 'boolean') {
      return { status: 400 };
    }
    if (color !== undefined) rows[0].color = color;
    if (description !== undefined) rows[0].description = description;
    if (typeof hidden === 'boolean') rows[0].hidden = hidden;
  }
  statements.push(
    db
      .prepare(`INSERT INTO budget_records (table_name, record_key, row_json)
    SELECT 'tags', json_extract(value, '$.id'), value FROM json_each(?1)
    WHERE EXISTS (SELECT 1 FROM budget_revisions WHERE id = 'hosted-budget' AND revision = ?2)
    ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json`)
      .bind(JSON.stringify(rows), revision),
  );
  statements.push(
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  );
  const committed = (await db.batch(statements)).at(-1)?.meta.changes === 1;
  if (!committed) return { status: 409 };
  return {
    status: 200,
    result: action === 'discover' ? await listTags(db) : result,
  };
}
