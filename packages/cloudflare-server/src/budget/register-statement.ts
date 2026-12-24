import type {
  BudgetTransactionImport,
  TransactionUpdate,
} from '#server/budget/budget-repository';
import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { changeRegisterTransactions } from '#server/budget/register-transactions';

type Existing = {
  id: string;
  date: number;
  amount: number;
  payee: string | null;
  payee_name: string | null;
  notes: string | null;
  imported_id: string | null;
  category: string | null;
  cleared: number;
  reconciled: number;
  tombstone: number;
  linked: number;
};

export async function importRegisterStatement(
  db: D1Database,
  body: Record<string, unknown>,
) {
  const { account, rows, preview, reconcile, reimportDeleted } = body;
  if (
    typeof account !== 'string' ||
    !account ||
    account.length > 256 ||
    !Array.isArray(rows) ||
    rows.length > 500
  ) {
    return null;
  }
  const incoming: {
    source: Record<string, unknown>;
    date: number;
    amount: number;
    name: string;
    financialId: string | null;
  }[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const source = row as Record<string, unknown>;
    const date = parseLedgerDate(
      typeof source.date === 'string' ? source.date : null,
    );
    const amount = source.amount;
    const name = source.payee_name ?? source.imported_payee ?? '';
    const financialId = source.imported_id ?? null;
    if (
      date === null ||
      typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      Math.abs(amount) >= 2 ** 51 ||
      typeof name !== 'string' ||
      name.length > 1000 ||
      (financialId !== null &&
        (typeof financialId !== 'string' ||
          !financialId ||
          financialId.length > 256)) ||
      (source.notes != null &&
        (typeof source.notes !== 'string' || source.notes.length > 5000)) ||
      (source.category != null && typeof source.category !== 'string')
    ) {
      return null;
    }
    incoming.push({ source, date, amount, name: name.trim(), financialId });
  }
  const [version, accountRow, matches, payees] = await db.batch([
    db.prepare(
      "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
    ),
    db
      .prepare(
        'SELECT id FROM budget_accounts WHERE id = ? AND closed = 0 AND tombstone = 0',
      )
      .bind(account),
    db
      .prepare(`SELECT t.id, t.date, t.amount, t.payee_id AS payee, coalesce(p.name, t.imported_description) AS payee_name,
        t.notes, t.financial_id AS imported_id, t.category_id AS category, t.cleared, t.reconciled, t.tombstone,
        (t.is_parent = 1 OR t.transferred_id IS NOT NULL OR p.transfer_acct IS NOT NULL) AS linked
      FROM budget_transactions t LEFT JOIN budget_payees p ON p.id = t.payee_id
      WHERE t.account_id = ?1 AND t.pending = 0 AND t.is_child = 0
      AND (t.date IN (SELECT value FROM json_each(?2)) OR t.financial_id IN (SELECT value FROM json_each(?3)))
      ORDER BY t.tombstone, t.id LIMIT 5001`)
      .bind(
        account,
        JSON.stringify([...new Set(incoming.map(row => row.date))]),
        JSON.stringify(
          incoming.flatMap(row => (row.financialId ? [row.financialId] : [])),
        ),
      ),
    db.prepare(
      'SELECT id, name FROM budget_payees WHERE tombstone = 0 AND transfer_acct IS NULL ORDER BY id',
    ),
  ]);
  const revision = (version.results[0] as { revision: number } | undefined)
    ?.revision;
  if (
    !accountRow.results.length ||
    matches.results.length > 5000 ||
    revision === undefined
  ) {
    return null;
  }
  const existing = matches.results as Existing[];
  const normalize = (name: string) => name.trim().toLowerCase();
  const byName = new Map(
    (payees.results as { id: string; name: string }[]).map(row => [
      normalize(row.name),
      row.id,
    ]),
  );
  const added: BudgetTransactionImport[] = [];
  const updated: TransactionUpdate[] = [];
  const used = new Set<string>();
  const seen = new Set<string>();
  const updatedPreview = incoming.map(row => {
    const { source, financialId, date, amount, name } = row;
    const duplicate =
      reconcile && financialId !== null && seen.has(financialId);
    if (financialId) seen.add(financialId);
    const exact =
      reconcile && !duplicate
        ? existing.find(item => financialId && item.imported_id === financialId)
        : undefined;
    const similar =
      exact || duplicate || !reconcile
        ? undefined
        : existing.find(
            item =>
              !item.tombstone &&
              !used.has(item.id) &&
              (!financialId || !item.imported_id) &&
              item.date === date &&
              item.amount === amount &&
              normalize(item.payee_name ?? '') === normalize(name),
          );
    const match = exact ?? similar;
    if (match) used.add(match.id);
    const patch =
      match && !match.tombstone
        ? {
            id: match.id,
            ...(!match.imported_id && financialId && { financialId }),
            ...(source.cleared === true && !match.cleared && { cleared: true }),
            ...(!match.notes &&
              typeof source.notes === 'string' &&
              source.notes && { notes: source.notes }),
          }
        : null;
    const ignored = Boolean(
      duplicate ||
      (match &&
        (match.tombstone
          ? !reimportDeleted
          : match.reconciled ||
            match.linked ||
            !patch ||
            Object.keys(patch).length === 1)),
    );
    if (!ignored && patch) updated.push(patch);
    if (!ignored && !patch) {
      added.push({
        id: crypto.randomUUID(),
        accountId: account,
        date,
        amount,
        payeeId: byName.get(normalize(name)) ?? null,
        categoryId:
          typeof source.category === 'string' ? source.category : null,
        notes: typeof source.notes === 'string' ? source.notes : null,
        description: null,
        financialId,
        importedDescription: name || null,
        type: null,
        location: null,
        error: null,
        startingBalanceFlag: false,
        transferredId: null,
        sortOrder: Date.now(),
        isParent: false,
        isChild: false,
        tombstone: false,
        cleared: source.cleared === true,
      });
    }
    return {
      transaction: source,
      ignored,
      tombstone: Boolean(match?.tombstone),
      existing:
        match && !match.tombstone
          ? {
              ...match,
              date: String(match.date).replace(
                /^(\d{4})(\d{2})(\d{2})$/,
                '$1-$2-$3',
              ),
            }
          : undefined,
    };
  });
  if (!preview) {
    await changeRegisterTransactions(
      db,
      { revision, added, updated },
      'statement import',
    );
  }
  return {
    errors: [],
    updatedPreview,
    added: added.map(row => row.id),
    updated: updated.map(row => row.id),
  };
}
