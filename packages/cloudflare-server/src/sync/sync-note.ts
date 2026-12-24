import { runD1Query } from '#server/effect-d1';

type NoteState = { revision: number; note: string | null };

export async function readSyncNote(db: D1Database, id: string) {
  const [state] = await runD1Query<NoteState>(
    db,
    `SELECT revision, json_extract(row_json, '$.note') AS note
     FROM budget_revisions
     LEFT JOIN budget_records ON table_name = 'notes' AND record_key = ?
     WHERE budget_revisions.id = 'hosted-budget'`,
    [id],
  );
  if (!state) throw new Error('Missing hosted budget revision');
  return state;
}

export async function syncNote(
  db: D1Database,
  operation: {
    operationId: string;
    baseRevision: number;
    id: string;
    note: string;
  },
) {
  const { operationId, baseRevision, id, note } = operation;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([baseRevision, id, note])),
  );
  const fingerprint = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

  // D1 executes this batch atomically. Each changes() gates the next write
  // on the preceding statement, so retries and conflicts never advance revision.
  const [, , , receiptResult] = await db.batch<{
    revision: number;
    fingerprint: string;
  }>([
    db
      .prepare(`
      INSERT INTO budget_records (table_name, record_key, row_json)
      SELECT 'notes', ?1, json_object('id', ?1, 'note', ?2)
      FROM budget_revisions
      WHERE id = 'hosted-budget' AND revision = ?3
        AND NOT EXISTS (SELECT 1 FROM budget_sync_receipts WHERE operation_id = ?4)
      ON CONFLICT (table_name, record_key) DO UPDATE
      SET row_json = json_set(budget_records.row_json, '$.note', ?2)
    `)
      .bind(id, note, baseRevision, operationId),
    db.prepare(`
      UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() = 1
    `),
    db
      .prepare(`
      INSERT INTO budget_sync_receipts (operation_id, fingerprint, revision)
      SELECT ?, ?, revision FROM budget_revisions
      WHERE id = 'hosted-budget' AND changes() = 1
    `)
      .bind(operationId, fingerprint),
    db
      .prepare(`
      SELECT revision, fingerprint FROM budget_sync_receipts WHERE operation_id = ?
    `)
      .bind(operationId),
  ]);
  const receipt = receiptResult.results[0];
  if (!receipt) {
    return { status: 'conflict', current: await readSyncNote(db, id) } as const;
  }
  if (receipt.fingerprint !== fingerprint) {
    return { status: 'operation-id-reused' } as const;
  }
  return { status: 'applied', revision: receipt.revision } as const;
}
