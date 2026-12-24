import { parse } from 'csv-parse/sync';

import { parseAmount } from '#server/budget/ledger';
import { parseLedgerDate } from '#server/budget/ledger-transfers';

export const maxStatementBytes = 24_000;
const maxRows = 250;

type StatementRow = {
  date: number;
  amount: number;
  payee: string;
  notes: string;
};

export function parseStatement(text: string) {
  let records: string[][];
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      max_record_size: maxStatementBytes,
    });
  } catch {
    return null;
  }
  const [header, ...body] = records;
  if (!header || body.length === 0 || body.length > maxRows) return null;
  const columns = header.map(value => value.toLowerCase());
  if (new Set(columns).size !== columns.length) return null;
  const dateColumn = columns.indexOf('date');
  const amountColumn = columns.indexOf('amount');
  if (dateColumn < 0 || amountColumn < 0) return null;
  const payeeColumn = columns.indexOf('payee');
  const notesColumn = columns.indexOf('notes');
  const rows: StatementRow[] = [];
  for (const record of body) {
    const date = parseLedgerDate(record[dateColumn]);
    const amount = parseAmount(record[amountColumn]);
    const payee = record[payeeColumn] ?? '';
    const notes = record[notesColumn] ?? '';
    if (
      date === null ||
      amount === null ||
      amount === 0 ||
      payee.length > 256 ||
      notes.length > 500
    ) {
      return null;
    }
    rows.push({ date, amount, payee, notes });
  }
  return rows;
}

export async function importLedgerStatement(
  db: D1Database,
  account: string,
  text: string,
) {
  if (new TextEncoder().encode(text).length > maxStatementBytes) return null;
  const rows = parseStatement(text);
  if (!rows) return null;
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(rows)),
  );
  const fingerprint = Array.from(new Uint8Array(bytes), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const id = crypto.randomUUID();
  const [record] = await db.batch([
    db
      .prepare(`INSERT INTO budget_statement_imports (id, account_id, fingerprint, revision, row_count)
      SELECT ?1, a.id, ?2, r.revision + 1, ?3
      FROM budget_accounts a JOIN budget_revisions r ON r.id = 'hosted-budget'
      WHERE a.id = ?4 AND a.closed = 0 AND a.tombstone = 0
      ON CONFLICT (account_id, fingerprint) WHERE undone = 0 DO NOTHING`)
      .bind(id, fingerprint, rows.length, account),
    db
      .prepare(`INSERT INTO budget_transactions (id, account_id, date, amount, imported_description, notes, cleared)
      SELECT ?1 || ':' || key, ?2, json_extract(value, '$.date'), json_extract(value, '$.amount'),
        json_extract(value, '$.payee'), json_extract(value, '$.notes'), 0
      FROM json_each(?3) WHERE changes() = 1`)
      .bind(id, account, JSON.stringify(rows)),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return record.meta.changes ? { id, count: rows.length } : false;
}

export async function readUndoableStatement(db: D1Database, account: string) {
  return db
    .prepare(`SELECT i.id, i.row_count AS count FROM budget_statement_imports i
    JOIN budget_revisions r ON r.id = 'hosted-budget' AND r.revision = i.revision
    WHERE account_id = ? AND undone = 0`)
    .bind(account)
    .first<{ id: string; count: number }>();
}

export async function undoLedgerStatement(
  db: D1Database,
  account: string,
  id: string,
) {
  const [result] = await db.batch([
    db
      .prepare(`UPDATE budget_statement_imports SET undone = 1
      WHERE id = ?1 AND account_id = ?2 AND undone = 0
        AND revision = (SELECT revision FROM budget_revisions WHERE id = 'hosted-budget')`)
      .bind(id, account),
    db
      .prepare(`UPDATE budget_transactions SET tombstone = 1 WHERE account_id = ?2
      AND substr(id, 1, length(?1) + 1) = ?1 || ':' AND changes() = 1`)
      .bind(id, account),
    db.prepare(
      "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
    ),
  ]);
  return result.meta.changes === 1;
}
