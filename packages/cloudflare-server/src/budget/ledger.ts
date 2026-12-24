import { registerBatch } from '#server/budget/ledger-undo';

type Account = {
  id: string;
  name: string;
  offbudget: number;
  closed: number;
  balance: number;
};

type Entry = {
  id: string;
  date: number | null;
  account: string;
  payee: string | null;
  category: string | null;
  notes: string | null;
  amount: number;
  opening: number;
  cleared: number;
  reconciled: number;
  editable: number;
  splitEditable: number;
  transferEditable: number;
};

const pageSize = 50;

export async function readLedger(
  db: D1Database,
  accountId: string | null,
  search: string,
  page: number,
) {
  const accounts = await db
    .prepare(`
      SELECT a.id, a.name, a.offbudget, a.closed, COALESCE(SUM(t.amount), 0) AS balance
      FROM budget_accounts a
      LEFT JOIN budget_transactions t ON t.account_id = a.id
        AND t.tombstone = 0 AND t.is_child = 0 AND t.pending = 0
      WHERE a.tombstone = 0
      GROUP BY a.id
      ORDER BY a.closed, a.offbudget, a.sort_order, a.name
    `)
    .all<Account>();
  const account = accounts.results.find(row => row.id === accountId);
  const query = db.prepare(`
    SELECT t.id, t.date, a.name AS account, t.cleared, t.reconciled,
      (a.closed = 0 AND t.reconciled = 0 AND t.is_parent = 0
        AND t.starting_balance_flag = 0 AND t.transferred_id IS NULL
        AND p.transfer_acct IS NULL) AS editable,
      (a.closed = 0 AND t.reconciled = 0 AND t.is_parent = 1
        AND t.starting_balance_flag = 0 AND t.transferred_id IS NULL
        AND p.transfer_acct IS NULL) AS splitEditable,
      (a.closed = 0 AND t.reconciled = 0 AND t.is_parent = 0
        AND t.starting_balance_flag = 0 AND t.transferred_id IS NOT NULL) AS transferEditable,
      COALESCE(p.name, transfer.name, paired_account.name, t.description, t.imported_description) AS payee,
      c.name AS category, t.notes, t.amount, t.starting_balance_flag AS opening
    FROM budget_transactions t
    JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0
    LEFT JOIN budget_payees p ON p.id = t.payee_id
    LEFT JOIN budget_accounts transfer ON transfer.id = p.transfer_acct
    LEFT JOIN budget_transactions paired ON paired.id = t.transferred_id AND paired.transferred_id = t.id AND paired.tombstone = 0
    LEFT JOIN budget_accounts paired_account ON paired_account.id = paired.account_id AND paired_account.tombstone = 0
    LEFT JOIN budget_categories c ON c.id = t.category_id
    WHERE t.tombstone = 0 AND t.is_child = 0 AND t.pending = 0
      AND (?1 IS NULL OR t.account_id = ?1)
      AND (?2 = '' OR instr(lower(coalesce(p.name, transfer.name, paired_account.name, t.description, t.imported_description, '')), lower(?2)) > 0
        OR instr(lower(coalesce(t.notes, '')), lower(?2)) > 0
        OR instr(lower(coalesce(c.name, '')), lower(?2)) > 0
        OR instr(lower(a.name), lower(?2)) > 0)
    ORDER BY t.date DESC, t.sort_order DESC, t.id DESC LIMIT ?3 OFFSET ?4
  `);
  const entries = await query
    .bind(accountId, search, pageSize + 1, pageSize * (page - 1))
    .all<Entry>();
  return {
    accounts: accounts.results,
    account,
    entries: entries.results.slice(0, pageSize),
    hasNext: entries.results.length > pageSize,
  };
}

type Option = { id: string; name: string };

export async function readEntryOptions(db: D1Database) {
  const [payees, categories] = await db.batch<Option>([
    db.prepare(
      'SELECT id, name FROM budget_payees WHERE tombstone = 0 AND transfer_acct IS NULL ORDER BY name, id',
    ),
    db.prepare(
      `SELECT c.id, c.name FROM budget_categories c
       JOIN budget_category_groups g ON g.id = c.category_group_id
       WHERE c.tombstone = 0 AND c.hidden = 0 AND g.tombstone = 0 AND g.hidden = 0
       ORDER BY c.name, c.id`,
    ),
  ]);
  return { payees: payees.results, categories: categories.results };
}

type EntryInput = {
  account: string;
  date: number;
  payee: string | null;
  category: string | null;
  notes: string;
  amount: number;
  cleared: boolean;
};

export async function addLedgerEntry(db: D1Database, input: EntryInput) {
  const result = await registerBatch(db, 'transaction creation', [
    db
      .prepare(`
      INSERT INTO budget_transactions (id, account_id, date, payee_id, category_id, notes, amount, cleared)
      SELECT ?, a.id, ?, ?, ?, ?, ?, ?
      FROM budget_accounts a
      WHERE a.id = ? AND a.tombstone = 0 AND a.closed = 0
        AND (?3 IS NULL OR EXISTS (
          SELECT 1 FROM budget_payees WHERE id = ?3 AND tombstone = 0 AND transfer_acct IS NULL
        ))
        AND (?4 IS NULL OR EXISTS (
          SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
          WHERE c.id = ?4 AND c.tombstone = 0 AND c.hidden = 0 AND g.tombstone = 0 AND g.hidden = 0
        ))
    `)
      .bind(
        crypto.randomUUID(),
        input.date,
        input.payee,
        input.category,
        input.notes,
        input.amount,
        Number(input.cleared),
        input.account,
      ),
    db.prepare(`
      UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() > 0
    `),
  ]);
  return result[1].meta.changes === 1;
}

export async function readEditableEntry(
  db: D1Database,
  id: string,
  account: string | null,
) {
  return db
    .prepare(`
    SELECT t.account_id AS account, t.date, t.payee_id AS payee,
      t.category_id AS category, t.notes, t.amount, t.cleared
    FROM budget_transactions t
    JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0
    LEFT JOIN budget_payees p ON p.id = t.payee_id
    WHERE t.id = ?1 AND (?2 IS NULL OR t.account_id = ?2)
      AND t.tombstone = 0 AND t.pending = 0 AND t.reconciled = 0
      AND t.is_parent = 0 AND t.is_child = 0 AND t.starting_balance_flag = 0
      AND t.transferred_id IS NULL AND p.transfer_acct IS NULL
  `)
    .bind(id, account)
    .first<{
      account: string;
      date: number | null;
      payee: string | null;
      category: string | null;
      notes: string | null;
      amount: number;
      cleared: number;
    }>();
}

export async function updateLedgerEntry(
  db: D1Database,
  id: string,
  input: Omit<EntryInput, 'account'>,
  account: string | null,
) {
  const [, result] = await registerBatch(db, 'transaction edit', [
    db
      .prepare(`
      UPDATE budget_transactions AS t
      SET date = ?1, payee_id = ?2, category_id = ?3, notes = ?4, amount = ?5, cleared = ?6
      WHERE t.id = ?7 AND (?8 IS NULL OR t.account_id = ?8)
        AND t.tombstone = 0 AND t.pending = 0 AND t.reconciled = 0
        AND t.is_parent = 0 AND t.is_child = 0 AND t.starting_balance_flag = 0
        AND t.transferred_id IS NULL
        AND EXISTS (SELECT 1 FROM budget_accounts a WHERE a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0)
        AND NOT EXISTS (SELECT 1 FROM budget_payees p WHERE p.id = t.payee_id AND p.transfer_acct IS NOT NULL)
        AND (?2 IS t.payee_id OR ?2 IS NULL OR EXISTS (
          SELECT 1 FROM budget_payees WHERE id = ?2 AND tombstone = 0 AND transfer_acct IS NULL
        ))
        AND (?3 IS t.category_id OR ?3 IS NULL OR EXISTS (
          SELECT 1 FROM budget_categories c JOIN budget_category_groups g ON g.id = c.category_group_id
          WHERE c.id = ?3 AND c.tombstone = 0 AND c.hidden = 0 AND g.tombstone = 0 AND g.hidden = 0
        ))
    `)
      .bind(
        input.date,
        input.payee,
        input.category,
        input.notes,
        input.amount,
        Number(input.cleared),
        id,
        account,
      ),
    db.prepare(`
      UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() > 0
    `),
  ]);
  return result.meta.changes === 1;
}

export async function setEntriesCleared(
  db: D1Database,
  ids: string[],
  account: string | null,
  cleared: boolean,
) {
  const unique = [...new Set(ids)];
  if (unique.length === 0 || unique.length > pageSize) return false;

  // Compare the eligible count before writing anything. A stale selection
  // must not silently update only the rows that are still editable.
  const [, result] = await registerBatch(db, 'cleared status change', [
    db
      .prepare(`
      WITH eligible AS MATERIALIZED (
        SELECT t.id
        FROM json_each(?2) selected
        JOIN budget_transactions t ON t.id = selected.value
        JOIN budget_accounts a ON a.id = t.account_id AND a.tombstone = 0 AND a.closed = 0
        LEFT JOIN budget_payees p ON p.id = t.payee_id
        WHERE (?3 IS NULL OR t.account_id = ?3)
          AND t.tombstone = 0 AND t.pending = 0 AND t.reconciled = 0
          AND t.is_parent = 0 AND t.is_child = 0 AND t.starting_balance_flag = 0
          AND t.transferred_id IS NULL AND p.transfer_acct IS NULL
      )
      UPDATE budget_transactions SET cleared = ?1
      WHERE id IN (SELECT id FROM eligible) AND (SELECT COUNT(*) FROM eligible) = ?4
    `)
      .bind(Number(cleared), JSON.stringify(unique), account, unique.length),
    db.prepare(`
      UPDATE budget_revisions SET revision = revision + 1
      WHERE id = 'hosted-budget' AND changes() > 0
    `),
  ]);
  return result.meta.changes === 1;
}

export function parseAmount(input: FormDataEntryValue | null) {
  if (
    typeof input !== 'string' ||
    !/^-?\d{1,10}(\.\d{1,2})?$/.test(input.trim())
  ) {
    return null;
  }
  const [whole, decimal = ''] = input.trim().replace(/^-/, '').split('.');
  return (
    (Number(whole) * 100 + Number(decimal.padEnd(2, '0'))) *
    (input.trim().startsWith('-') ? -1 : 1)
  );
}

export async function createLedgerAccount(
  db: D1Database,
  name: string,
  openingBalance: number,
  date: number,
  offBudget: boolean,
) {
  const id = crypto.randomUUID();
  const statements = [
    db
      .prepare(`
      INSERT INTO budget_accounts (id, name, offbudget, sort_order)
      VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM budget_accounts))
    `)
      .bind(id, name, Number(offBudget)),
    db
      .prepare(
        "INSERT INTO budget_payees (id, name, transfer_acct) VALUES (?, '', ?)",
      )
      .bind(crypto.randomUUID(), id),
  ];
  if (openingBalance !== 0) {
    statements.push(
      db
        .prepare(`
        INSERT INTO budget_transactions (id, account_id, amount, date, starting_balance_flag, cleared)
        VALUES (?, ?, ?, ?, 1, 1)
      `)
        .bind(crypto.randomUUID(), id, openingBalance, date),
    );
  }
  statements.push(
    db.prepare(`
    UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget'
  `),
  );
  await registerBatch(db, 'account creation', statements);
  return id;
}
