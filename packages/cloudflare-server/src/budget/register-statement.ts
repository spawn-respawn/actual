import type {
  BudgetTransactionImport,
  TransactionUpdate,
} from '#server/budget/budget-repository';
import { parseLedgerDate } from '#server/budget/ledger-transfers';
import { changeRegisterTransactions } from '#server/budget/register-transactions';
import { runRules } from '#server/budget/rule-management';
import { BudgetMutationError } from '#server/hosted-errors';

const PAYEE_NAME_NORMALIZATIONS = ['original', 'title-case'] as const;
type PayeeNameNormalization = (typeof PAYEE_NAME_NORMALIZATIONS)[number];

type Existing = {
  id: string;
  date: number;
  amount: number;
  payee: string | null;
  payee_name: string | null;
  imported_payee: string | null;
  notes: string | null;
  imported_id: string | null;
  category: string | null;
  cleared: number;
  reconciled: number;
  tombstone: number;
  is_parent: number;
  transfer_id: string | null;
  transfer_acct: string | null;
};

type Incoming = {
  source: Record<string, unknown>;
  date: number;
  amount: number;
  name: string;
  payeeId: string | null;
  categoryId: string | null;
  notes: string | null;
  importedId: string | null;
  importedPayee: string | null;
  cleared: boolean | undefined;
  financialId: string | null;
  forceAdd: boolean;
  duplicate: boolean;
  ruledAccount?: string;
  match?: Existing;
};

function titlePayeeName(name: string) {
  let result = '';
  let capitalize = true;
  for (const character of name.toLowerCase()) {
    if (/[\s(./-]/.test(character)) {
      result += character;
      capitalize = true;
    } else if (capitalize) {
      result += character.toUpperCase();
      capitalize = false;
    } else {
      result += character;
    }
  }
  return result;
}

function normalizePayeeName(
  name: string,
  normalization: PayeeNameNormalization,
) {
  if (normalization === 'original') return name;
  return titlePayeeName(name);
}

function shiftLedgerDate(date: number, days: number) {
  const text = String(date);
  const value = new Date(
    `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00Z`,
  );
  value.setUTCDate(value.getUTCDate() + days);
  return Number(value.toISOString().slice(0, 10).replaceAll('-', ''));
}

async function readReimportDeletedPreference(db: D1Database, account: string) {
  const row = await db
    .prepare(
      `SELECT json_extract(row_json, '$.value') AS value FROM budget_records
       WHERE table_name = 'preferences' AND record_key IN (?1, ?2) ORDER BY CASE record_key WHEN ?1 THEN 0 ELSE 1 END LIMIT 1`,
    )
    .bind(
      `sync-reimport-deleted-${account}`,
      `import-reimport-deleted-${account}`,
    )
    .first<{ value: unknown }>();
  if (row?.value == null) return true;
  return String(row.value) !== 'false';
}

export async function importRegisterStatement(
  db: D1Database,
  body: Record<string, unknown>,
) {
  const opts =
    body.opts && typeof body.opts === 'object' && !Array.isArray(body.opts)
      ? (body.opts as Record<string, unknown>)
      : {};
  const { account, rows, preview, reconcile } = body;
  const reimportOverride = body.reimportDeleted ?? opts.reimportDeleted;
  const defaultClearedInput = body.defaultCleared ?? opts.defaultCleared;
  const normalizationInput =
    body.payeeNameNormalization ?? opts.payeeNameNormalization;
  if (
    typeof account !== 'string' ||
    !account ||
    account.length > 256 ||
    !Array.isArray(rows) ||
    rows.length > 500
  ) {
    return null;
  }
  const normalization: PayeeNameNormalization =
    normalizationInput === undefined
      ? 'title-case'
      : typeof normalizationInput === 'string' &&
          (PAYEE_NAME_NORMALIZATIONS as readonly string[]).includes(
            normalizationInput,
          )
        ? (normalizationInput as PayeeNameNormalization)
        : (() => {
            throw new BudgetMutationError({
              kind: 'invalid',
              message: 'Invalid payee name normalization',
            });
          })();
  const defaultCleared =
    typeof defaultClearedInput === 'boolean' ? defaultClearedInput : true;
  const reimportDeleted =
    typeof reimportOverride === 'boolean'
      ? reimportOverride
      : await readReimportDeletedPreference(db, account);

  const [version, accountRow, payeeRows, categoryRows, existingRows] =
    await db.batch([
      db.prepare(
        "SELECT revision FROM budget_revisions WHERE id = 'hosted-budget'",
      ),
      db
        .prepare(
          'SELECT id FROM budget_accounts WHERE id = ? AND closed = 0 AND tombstone = 0',
        )
        .bind(account),
      db.prepare(
        'SELECT id, name FROM budget_payees WHERE tombstone = 0 AND transfer_acct IS NULL ORDER BY id',
      ),
      db.prepare(
        'SELECT id FROM budget_categories WHERE tombstone = 0 ORDER BY id',
      ),
      db
        .prepare(
          `SELECT t.id, t.date, t.amount, t.payee_id AS payee,
            COALESCE(p.name, t.imported_description) AS payee_name,
            t.imported_description AS imported_payee,
            t.notes, t.financial_id AS imported_id,
            t.category_id AS category, t.cleared, t.reconciled, t.tombstone,
            t.is_parent, t.transferred_id AS transfer_id,
            p.transfer_acct
           FROM budget_transactions t
           LEFT JOIN budget_payees p ON p.id = t.payee_id
           WHERE t.account_id = ? AND t.pending = 0 AND t.is_child = 0
             AND t.date IS NOT NULL
           ORDER BY t.tombstone, t.id LIMIT 10000`,
        )
        .bind(account),
    ]);
  const revision = (version.results[0] as { revision: number } | undefined)
    ?.revision;
  if (!accountRow.results.length || revision === undefined) {
    return null;
  }
  const existing = existingRows.results as Existing[];
  const categories = new Set(
    (categoryRows.results as { id: string }[]).map(row => row.id),
  );
  const normalize = (name: string) => name.trim().toLowerCase();
  const payeeIdByName = new Map(
    (payeeRows.results as { id: string; name: string }[]).map(row => [
      normalize(row.name),
      row.id,
    ]),
  );
  const newPayees = new Map<string, { id: string; name: string }>();
  const resolvePayee = (name: string | null) => {
    if (!name) return null;
    const key = normalize(name);
    const existingId = payeeIdByName.get(key);
    if (existingId) return existingId;
    const pending = newPayees.get(key);
    if (pending) return pending.id;
    const payee = { id: crypto.randomUUID(), name };
    newPayees.set(key, payee);
    return payee.id;
  };

  const incoming: Incoming[] = [];
  const seenFinancialIds = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const source = row as Record<string, unknown>;
    const date = parseLedgerDate(
      typeof source.date === 'string' ? source.date : null,
    );
    const amount = source.amount;
    const rawName = source.payee_name ?? source.imported_payee ?? '';
    const financialId =
      typeof source.imported_id === 'string' && source.imported_id
        ? source.imported_id
        : null;
    if (
      date === null ||
      typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      Math.abs(amount) >= 2 ** 51 ||
      typeof rawName !== 'string' ||
      rawName.length > 1000 ||
      (financialId !== null && financialId.length > 256) ||
      (source.notes != null &&
        (typeof source.notes !== 'string' || source.notes.length > 5000)) ||
      (source.category != null && typeof source.category !== 'string') ||
      (source.cleared !== undefined && typeof source.cleared !== 'boolean') ||
      (source.imported_payee != null &&
        typeof source.imported_payee !== 'string')
    ) {
      return null;
    }
    const trimmed = rawName.trim();
    const name = trimmed ? normalizePayeeName(trimmed, normalization) : '';
    const importedPayee =
      typeof source.imported_payee === 'string' && source.imported_payee.trim()
        ? source.imported_payee.trim().slice(0, 1000)
        : name || null;
    const duplicate =
      reconcile === true &&
      financialId !== null &&
      seenFinancialIds.has(financialId);
    if (reconcile === true && financialId) seenFinancialIds.add(financialId);
    const payeeId = resolvePayee(name || null);
    incoming.push({
      source,
      date,
      amount,
      name,
      payeeId,
      categoryId:
        typeof source.category === 'string' && categories.has(source.category)
          ? source.category
          : null,
      notes:
        typeof source.notes === 'string' && source.notes.trim()
          ? source.notes
          : null,
      importedId: financialId,
      importedPayee,
      cleared: typeof source.cleared === 'boolean' ? source.cleared : undefined,
      financialId,
      forceAdd: source.forceAddTransaction === true,
      duplicate,
    });
  }

  for (const item of incoming) {
    const publicTransaction: Record<string, unknown> = {
      id: crypto.randomUUID(),
      account,
      payee: item.payeeId ?? undefined,
      payee_name: item.name || undefined,
      category: item.categoryId,
      amount: item.amount,
      date: String(item.date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
      notes: item.notes,
      imported_payee: item.importedPayee,
      imported_id: item.financialId ?? undefined,
      cleared: item.cleared ?? defaultCleared,
    };
    const ruled = (await runRules(db, publicTransaction)) as Record<
      string,
      unknown
    >;
    if (
      typeof ruled.payee === 'string' &&
      ruled.payee &&
      ruled.payee !== 'new'
    ) {
      item.payeeId = ruled.payee;
    }
    if (typeof ruled.category === 'string' && categories.has(ruled.category)) {
      item.categoryId = ruled.category;
    } else if (ruled.category === null) {
      item.categoryId = null;
    }
    if (typeof ruled.amount === 'number') {
      item.amount = ruled.amount;
    }
    if (typeof ruled.notes === 'string' && ruled.notes.length > 0) {
      item.notes = ruled.notes;
    }
    if (typeof ruled.cleared === 'boolean') {
      item.cleared = ruled.cleared;
    }
    if (typeof ruled.account === 'string' && ruled.account) {
      item.ruledAccount = ruled.account;
    }
  }

  const claim = (item: Incoming, match: Existing | undefined) => {
    item.match = match;
  };
  const claimed = new Set<string>();
  const fuzzyDatasets = new Map<Incoming, Existing[]>();

  for (const item of incoming) {
    if (reconcile === true && item.financialId) {
      const exact = existing.find(
        candidate => candidate.imported_id === item.financialId,
      );
      if (exact) {
        claim(item, exact);
        claimed.add(exact.id);
      }
    }
    if (item.match || reconcile !== true) continue;
    const fuzzy = existing
      .filter(
        candidate =>
          !candidate.tombstone &&
          candidate.date >= shiftLedgerDate(item.date, -7) &&
          candidate.date <= shiftLedgerDate(item.date, 7) &&
          candidate.amount === item.amount &&
          (!item.financialId || !candidate.imported_id),
      )
      .sort((a, b) => {
        const aDays = Math.abs(a.date - item.date);
        const bDays = Math.abs(b.date - item.date);
        return aDays - bDays || a.id.localeCompare(b.id);
      });
    fuzzyDatasets.set(item, fuzzy);
  }

  if (reconcile) {
    for (const item of incoming) {
      if (item.match || item.duplicate) continue;
      const fuzzy = fuzzyDatasets.get(item) ?? [];
      const match = fuzzy.find(
        candidate =>
          !claimed.has(candidate.id) &&
          item.payeeId !== null &&
          candidate.payee === item.payeeId,
      );
      if (match) {
        claim(item, match);
        claimed.add(match.id);
      }
    }
    for (const item of incoming) {
      if (item.match || item.duplicate) continue;
      const fuzzy = fuzzyDatasets.get(item) ?? [];
      const match = fuzzy.find(candidate => !claimed.has(candidate.id));
      if (match) {
        claim(item, match);
        claimed.add(match.id);
      }
    }
  }

  const added: BudgetTransactionImport[] = [];
  const updated: TransactionUpdate[] = [];
  const updatedPreview: Array<{
    transaction: Record<string, unknown>;
    existing?: Omit<Existing, 'date' | 'cleared' | 'reconciled'> & {
      date: string;
      cleared: boolean;
      reconciled: boolean;
    };
    ignored?: boolean;
    tombstone?: boolean;
  }> = [];
  const usedPayees = new Set<string>();
  const now = Date.now();

  for (let index = 0; index < incoming.length; index++) {
    const item = incoming[index];
    const source = item.source;
    const match = item.match;
    const duplicate = item.duplicate;
    if (match && !item.forceAdd) {
      if (duplicate) {
        updatedPreview.push({ transaction: source, ignored: true });
        continue;
      }
      if (match.reconciled) {
        updatedPreview.push({ transaction: source, ignored: true });
        continue;
      }
      if (match.tombstone) {
        if (!reimportDeleted) {
          updatedPreview.push({
            transaction: source,
            ignored: true,
            tombstone: true,
          });
          continue;
        }
      } else {
        const patch: TransactionUpdate = {
          id: match.id,
          ...(item.financialId && match.imported_id !== item.financialId
            ? { financialId: item.financialId }
            : {}),
          ...(match.payee === null && item.payeeId
            ? { payeeId: item.payeeId }
            : {}),
          ...(match.category === null && item.categoryId
            ? { categoryId: item.categoryId }
            : {}),
          ...(item.importedPayee && match.imported_payee !== item.importedPayee
            ? { importedDescription: item.importedPayee }
            : {}),
          ...(match.notes === null && item.notes ? { notes: item.notes } : {}),
          ...(item.cleared === true && !match.cleared ? { cleared: true } : {}),
        };
        const keys = Object.keys(patch).filter(key => key !== 'id');
        const existingEntity = {
          ...match,
          date: String(match.date).replace(
            /^(\d{4})(\d{2})(\d{2})$/,
            '$1-$2-$3',
          ),
          cleared: Boolean(match.cleared),
          reconciled: Boolean(match.reconciled),
        };
        if (keys.length === 0) {
          updatedPreview.push({
            transaction: source,
            existing: existingEntity,
            ignored: true,
          });
        } else {
          updated.push(patch);
          if ('payeeId' in patch && item.payeeId) {
            usedPayees.add(item.payeeId);
          }
          updatedPreview.push({
            transaction: source,
            existing: existingEntity,
          });
          if (match.is_parent && item.cleared === true && !match.cleared) {
            const { results: children } = await db
              .prepare(
                'SELECT id FROM budget_transactions WHERE parent_id = ? AND is_child = 1 AND tombstone = 0',
              )
              .bind(match.id)
              .all<{ id: string }>();
            for (const child of children) {
              updated.push({ id: child.id, cleared: true });
            }
          }
        }
        continue;
      }
    }
    if (duplicate) {
      updatedPreview.push({ transaction: source, ignored: true });
      continue;
    }
    if (item.payeeId) usedPayees.add(item.payeeId);
    const addedId = crypto.randomUUID();
    added.push({
      id: addedId,
      accountId: item.ruledAccount ?? account,
      date: item.date,
      amount: item.amount,
      payeeId: item.payeeId,
      categoryId: item.categoryId,
      notes: item.notes,
      description: null,
      financialId: item.financialId,
      importedDescription: item.importedPayee,
      type: null,
      location: null,
      error: null,
      startingBalanceFlag: false,
      transferredId: null,
      sortOrder: now - index,
      isParent: false,
      isChild: false,
      tombstone: false,
      cleared: item.cleared ?? defaultCleared,
    });
    updatedPreview.push({ transaction: source, ignored: false });
  }

  if (!preview) {
    const payeesToInsert = [...newPayees.values()].filter(payee =>
      usedPayees.has(payee.id),
    );
    if (payeesToInsert.length > 0) {
      await db.batch(
        payeesToInsert.map(payee =>
          db
            .prepare(
              `INSERT INTO budget_payees (id, name, tombstone)
               SELECT ?1, ?2, 0 WHERE NOT EXISTS (
                 SELECT 1 FROM budget_payees WHERE lower(name) = lower(?2) AND tombstone = 0
               )`,
            )
            .bind(payee.id, payee.name),
        ),
      );
    }
    if (added.length > 0 || updated.length > 0) {
      await changeRegisterTransactions(
        db,
        { revision, added, updated },
        'statement import',
      );
    }
  }
  return {
    errors: [],
    updatedPreview,
    added: added.map(row => row.id),
    updated: updated.map(row => row.id),
  };
}
