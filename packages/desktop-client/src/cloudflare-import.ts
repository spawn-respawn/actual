import { send } from '@actual-app/core/platform/client/connection';
import { captureException } from '@actual-app/core/platform/exceptions';

type SourceRow = Record<string, unknown>;

const IMPORT_BATCH_SIZE = 90;
const TOKEN_STORAGE_KEY = 'actual-cloudflare-token';

export async function importCurrentBudgetToCloudflare(
  promptForToken: (message: string) => string | null,
): Promise<boolean> {
  const health = await fetch('/health', { cache: 'no-store' });
  if (
    !health.ok ||
    !health.headers.get('content-type')?.includes('application/json')
  ) {
    return false;
  }

  const token =
    localStorage.getItem(TOKEN_STORAGE_KEY) ??
    promptForToken('Enter the Cloudflare single-user token:');
  if (!token) {
    throw new Error('Cloudflare import cancelled');
  }
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
  const importId = crypto.randomUUID();

  const tables: Array<{ name: string; rows: SourceRow[] }> = [
    {
      name: 'accounts',
      rows: (await queryTable('accounts')).map(toAccount),
    },
    {
      name: 'category-groups',
      rows: (await queryTable('category_groups')).map(toCategoryGroup),
    },
    {
      name: 'categories',
      rows: (await queryTable('categories')).map(toCategory),
    },
    {
      name: 'payees',
      rows: (await queryTable('payees')).map(toPayee),
    },
    {
      name: 'transactions',
      rows: (await queryTable('transactions')).map(toTransaction),
    },
  ];

  let replace = true;
  for (const table of tables) {
    for (const rows of chunks(table.rows)) {
      await uploadRows(token, importId, table.name, rows, replace);
      replace = false;
    }
    if (table.rows.length === 0 && replace) {
      await uploadRows(token, importId, table.name, [], true);
      replace = false;
    }
  }

  const response = await fetch('/budget/import/commit', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ importId }),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare import commit failed (${response.status})`);
  }
  const result = (await response.json()) as {
    counts?: {
      accounts: number;
      categoryGroups: number;
      categories: number;
      payees: number;
      transactions: number;
    };
  };
  const expectedCounts = {
    accounts: tables[0].rows.length,
    categoryGroups: tables[1].rows.length,
    categories: tables[2].rows.length,
    payees: tables[3].rows.length,
    transactions: tables[4].rows.length,
  };
  if (JSON.stringify(result.counts) !== JSON.stringify(expectedCounts)) {
    throw new Error('Cloudflare import verification failed');
  }

  return true;
}

export async function syncMutation(
  name: string,
  args: unknown,
  result: unknown,
): Promise<void> {
  if (!(await isCloudflareWorker())) {
    return;
  }
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    return;
  }

  const changes = normalizeTransactionChanges(name, args);
  if (changes) {
    await postMutation('/budget/transactions/batch', token, changes);
    return;
  }

  const entityChanges = normalizeEntityChanges(name, args, result);
  if (entityChanges) {
    await postMutation('/budget/entities/batch', token, entityChanges);
  }
}

async function postMutation(
  path: string,
  token: string,
  changes: unknown,
): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(changes),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare mutation sync failed (${response.status})`);
  }
}

export async function hydrateBudgetFromCloudflare(): Promise<boolean> {
  if (!(await isCloudflareWorker())) {
    return false;
  }
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    return false;
  }

  try {
    const response = await fetch('/budget/snapshot', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`Cloudflare budget read failed (${response.status})`);
    }

    const snapshot = (await response.json()) as CloudflareBudgetSnapshot;
    await send('budget-hydrate', {
      accounts: snapshot.accounts.map(toLocalAccount),
      categoryGroups: snapshot.categoryGroups.map(toLocalCategoryGroup),
      categories: snapshot.categories.map(toLocalCategory),
      payees: snapshot.payees.map(toLocalPayee),
      transactions: snapshot.transactions.map(toLocalTransaction),
    });
    return true;
  } catch (error) {
    captureException(error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

let cloudflareWorker: boolean | undefined;
async function isCloudflareWorker(): Promise<boolean> {
  if (cloudflareWorker !== undefined) {
    return cloudflareWorker;
  }
  const response = await fetch('/health', { cache: 'no-store' });
  cloudflareWorker =
    response.ok &&
    response.headers.get('content-type')?.includes('application/json') === true;
  return cloudflareWorker;
}

type CloudflareBudgetSnapshot = {
  accounts: SourceRow[];
  categoryGroups: SourceRow[];
  categories: SourceRow[];
  payees: SourceRow[];
  transactions: SourceRow[];
};

type CloudflareEntityChanges = {
  accounts?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string }>;
  };
  categoryGroups?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string }>;
  };
  categories?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string }>;
  };
  payees?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string }>;
  };
  accountMoves?: Array<{ id: string; targetId: string | null }>;
  categoryMoves?: Array<{
    id: string;
    groupId: string;
    targetId: string | null;
  }>;
  categoryGroupMoves?: Array<{ id: string; targetId: string | null }>;
  payeeMerges?: Array<{ targetId: string; mergeIds: string[] }>;
};

function normalizeTransactionChanges(
  name: string,
  args: unknown,
): {
  added?: ReturnType<typeof toTransaction>[];
  updated?: ReturnType<typeof toTransactionPatch>[];
  deleted?: Array<{ id: string }>;
} | null {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }
  const value = args as Record<string, unknown>;
  if (name === 'transaction-add') {
    return { added: [toTransaction(value)] };
  }
  if (name === 'transaction-update') {
    return { updated: [toTransactionPatch(value)] };
  }
  if (name === 'transaction-delete') {
    return typeof value.id === 'string'
      ? { deleted: [{ id: value.id }] }
      : null;
  }
  if (name === 'transactions-batch-update') {
    return {
      added: rowsFrom(value.added).map(toTransaction),
      updated: rowsFrom(value.updated).map(toTransactionPatch),
      deleted: rowsFrom(value.deleted)
        .filter(row => typeof row.id === 'string')
        .map(row => ({ id: String(row.id) })),
    };
  }
  return null;
}

function normalizeEntityChanges(
  name: string,
  args: unknown,
  result: unknown,
): CloudflareEntityChanges | null {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }
  const value = args as SourceRow;
  const id = stringValue(result);

  if (name === 'account-create' && id) {
    return {
      accounts: {
        added: [
          {
            id,
            name: stringValue(value.name) ?? '',
            accountId: null,
            balanceCurrent: null,
            balanceAvailable: null,
            balanceLimit: null,
            mask: null,
            officialName: null,
            type: null,
            subtype: null,
            bank: null,
            sortOrder: null,
            offbudget: booleanValue(value.offBudget),
            closed: booleanValue(value.closed),
            tombstone: false,
          },
        ],
      },
    };
  }
  if (name === 'account-update') {
    return { accounts: { updated: [toAccountUpdate(value)] } };
  }
  if (name === 'account-close' || name === 'account-reopen') {
    return {
      accounts: {
        updated: [
          {
            id: requiredString(value.id),
            closed: name === 'account-close',
          },
        ],
      },
    };
  }
  if (name === 'account-move') {
    return {
      accountMoves: [
        {
          id: requiredString(value.id),
          targetId: stringValue(value.targetId),
        },
      ],
    };
  }
  if (name === 'category-create' && id) {
    return {
      categories: {
        added: [
          {
            id,
            name: stringValue(value.name) ?? '',
            isIncome: booleanValue(value.isIncome),
            categoryGroupId: stringValue(value.groupId),
            sortOrder: null,
            tombstone: false,
          },
        ],
      },
    };
  }
  if (name === 'category-update') {
    return { categories: { updated: [toCategoryUpdate(value)] } };
  }
  if (name === 'category-delete') {
    return {
      categories: { deleted: [{ id: requiredString(value.id) }] },
    };
  }
  if (name === 'category-move') {
    return {
      categoryMoves: [
        {
          id: requiredString(value.id),
          groupId: requiredString(value.groupId),
          targetId: stringValue(value.targetId),
        },
      ],
    };
  }
  if (name === 'category-group-create' && id) {
    return {
      categoryGroups: {
        added: [
          {
            id,
            name: stringValue(value.name) ?? '',
            isIncome: false,
            sortOrder: null,
            tombstone: false,
          },
        ],
      },
    };
  }
  if (name === 'category-group-update') {
    return {
      categoryGroups: { updated: [toCategoryGroupUpdate(value)] },
    };
  }
  if (name === 'category-group-delete') {
    return {
      categoryGroups: { deleted: [{ id: requiredString(value.id) }] },
    };
  }
  if (name === 'category-group-move') {
    return {
      categoryGroupMoves: [
        {
          id: requiredString(value.id),
          targetId: stringValue(value.targetId),
        },
      ],
    };
  }
  if (name === 'payee-create' && id) {
    return {
      payees: {
        added: [
          {
            id,
            name: stringValue(value.name) ?? '',
            transferAccountId: null,
            favorite: false,
            learnCategories: false,
            tombstone: false,
          },
        ],
      },
    };
  }
  if (name === 'payees-batch-change') {
    return {
      payees: {
        added: rowsFrom(value.added).map(toPayee),
        updated: rowsFrom(value.updated).map(toPayeeUpdate),
        deleted: rowsFrom(value.deleted)
          .filter(row => typeof row.id === 'string')
          .map(row => ({ id: String(row.id) })),
      },
    };
  }
  if (name === 'payees-merge') {
    return {
      payeeMerges: [
        {
          targetId: requiredString(value.targetId),
          mergeIds: stringIdsFrom(value.mergeIds),
        },
      ],
    };
  }
  return null;
}

async function queryTable(table: string): Promise<SourceRow[]> {
  const result = await window.$query(window.$q(table).withDead().select('*'));
  if (!Array.isArray(result)) {
    throw new Error(`Unable to read ${table} from the imported budget`);
  }
  return result.filter(
    (row): row is SourceRow =>
      row !== null && typeof row === 'object' && !Array.isArray(row),
  );
}

async function uploadRows(
  token: string,
  importId: string,
  table: string,
  rows: SourceRow[],
  replace: boolean,
): Promise<void> {
  const response = await fetch('/budget/import', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ importId, table, rows, replace }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(
      body?.error ?? `Cloudflare import failed (${response.status})`,
    );
  }
}

function chunks<T>(rows: T[]): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < rows.length; index += IMPORT_BATCH_SIZE) {
    result.push(rows.slice(index, index + IMPORT_BATCH_SIZE));
  }
  return result;
}

function toAccount(row: SourceRow) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name) ?? '',
    accountId: stringValue(row.account_id),
    balanceCurrent: numberValue(row.balance_current),
    balanceAvailable: numberValue(row.balance_available),
    balanceLimit: numberValue(row.balance_limit),
    mask: stringValue(row.mask),
    officialName: stringValue(row.official_name),
    type: stringValue(row.type),
    subtype: stringValue(row.subtype),
    bank: stringValue(row.bank),
    sortOrder: numberValue(row.sort_order),
    offbudget: booleanValue(row.offbudget),
    closed: booleanValue(row.closed),
    tombstone: booleanValue(row.tombstone),
  };
}

function toCategoryGroup(row: SourceRow) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name) ?? '',
    isIncome: booleanValue(row.is_income),
    sortOrder: numberValue(row.sort_order),
    tombstone: booleanValue(row.tombstone),
  };
}

function toCategory(row: SourceRow) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name) ?? '',
    isIncome: booleanValue(row.is_income),
    categoryGroupId: stringValue(row.cat_group),
    sortOrder: numberValue(row.sort_order),
    tombstone: booleanValue(row.tombstone),
  };
}

function toPayee(row: SourceRow) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name) ?? '',
    transferAccountId: stringValue(row.transfer_acct),
    favorite: booleanValue(row.favorite),
    learnCategories: booleanValue(row.learn_categories),
    tombstone: booleanValue(row.tombstone),
  };
}

function toAccountUpdate(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: optionalString(row, 'name'),
    offbudget: optionalBoolean(row, 'offbudget'),
    closed: optionalBoolean(row, 'closed'),
    sortOrder: optionalNumber(row, 'sort_order', 'sortOrder'),
    tombstone: optionalBoolean(row, 'tombstone'),
  };
}

function toCategoryUpdate(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: optionalString(row, 'name'),
    isIncome: optionalBoolean(row, 'is_income', 'isIncome'),
    categoryGroupId: optionalString(row, 'cat_group', 'group'),
    sortOrder: optionalNumber(row, 'sort_order', 'sortOrder'),
    tombstone: optionalBoolean(row, 'tombstone'),
  };
}

function toCategoryGroupUpdate(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: optionalString(row, 'name'),
    isIncome: optionalBoolean(row, 'is_income', 'isIncome'),
    sortOrder: optionalNumber(row, 'sort_order', 'sortOrder'),
    tombstone: optionalBoolean(row, 'tombstone'),
  };
}

function toPayeeUpdate(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: optionalString(row, 'name'),
    transferAccountId: optionalString(
      row,
      'transfer_acct',
      'transferAccountId',
    ),
    favorite: optionalBoolean(row, 'favorite'),
    learnCategories: optionalBoolean(
      row,
      'learn_categories',
      'learnCategories',
    ),
    tombstone: optionalBoolean(row, 'tombstone'),
  };
}

function toTransaction(row: SourceRow) {
  return {
    id: stringValue(row.id),
    accountId: stringValue(row.acct ?? row.account),
    payeeId: stringValue(row.payee_id ?? row.payee),
    categoryId: stringValue(row.categoryId ?? row.category),
    amount: numberValue(row.amount) ?? 0,
    description: stringValue(row.description),
    notes: stringValue(row.notes),
    date: dateValue(row.date),
    tombstone: booleanValue(row.tombstone),
    financialId: stringValue(row.financial_id ?? row.imported_id),
    type: stringValue(row.type),
    location: stringValue(row.location),
    error: stringValue(row.error),
    importedDescription: stringValue(row.imported_description),
    startingBalanceFlag: booleanValue(
      row.starting_balance_flag ?? row.startingBalanceFlag,
    ),
    transferredId: stringValue(row.transferred_id ?? row.transfer_id),
    sortOrder: numberValue(row.sort_order),
    isParent: booleanValue(row.isParent ?? row.is_parent),
    isChild: booleanValue(row.isChild ?? row.is_child),
  };
}

function toTransactionPatch(row: SourceRow) {
  return {
    id: stringValue(row.id),
    accountId: stringValue(row.acct ?? row.account),
    payeeId: stringValue(row.payee_id ?? row.payee),
    categoryId: stringValue(row.categoryId ?? row.category),
    amount: numberValue(row.amount) ?? 0,
    notes: stringValue(row.notes),
    date: dateValue(row.date),
    tombstone: booleanValue(row.tombstone),
  };
}

function toLocalAccount(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: stringValue(row.name) ?? '',
    account_id: stringValue(row.accountId),
    balance_current: numberValue(row.balanceCurrent),
    balance_available: numberValue(row.balanceAvailable),
    balance_limit: numberValue(row.balanceLimit),
    mask: stringValue(row.mask),
    official_name: stringValue(row.officialName),
    type: stringValue(row.type),
    subtype: stringValue(row.subtype),
    bank: stringValue(row.bank),
    sort_order: numberValue(row.sortOrder),
    offbudget: booleanValue(row.offbudget) ? 1 : 0,
    closed: booleanValue(row.closed) ? 1 : 0,
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
  };
}

function toLocalCategoryGroup(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: stringValue(row.name) ?? '',
    is_income: booleanValue(row.isIncome) ? 1 : 0,
    sort_order: numberValue(row.sortOrder),
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
  };
}

function toLocalCategory(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: stringValue(row.name) ?? '',
    is_income: booleanValue(row.isIncome) ? 1 : 0,
    cat_group: stringValue(row.categoryGroupId),
    sort_order: numberValue(row.sortOrder),
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
  };
}

function toLocalPayee(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: stringValue(row.name) ?? '',
    transfer_acct: stringValue(row.transferAccountId),
    favorite: booleanValue(row.favorite) ? 1 : 0,
    learn_categories: booleanValue(row.learnCategories) ? 1 : 0,
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
  };
}

function toLocalTransaction(row: SourceRow) {
  return {
    id: requiredString(row.id),
    acct: requiredString(row.accountId),
    payee: stringValue(row.payeeId),
    category: stringValue(row.categoryId),
    amount: numberValue(row.amount) ?? 0,
    notes: stringValue(row.notes),
    date: dateString(row.date),
    imported_id: stringValue(row.financialId),
    imported_payee: stringValue(row.importedDescription),
    starting_balance_flag: booleanValue(row.startingBalanceFlag) ? 1 : 0,
    transfer_id: stringValue(row.transferredId),
    sort_order: numberValue(row.sortOrder),
    is_parent: booleanValue(row.isParent) ? 1 : 0,
    is_child: booleanValue(row.isChild) ? 1 : 0,
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
  };
}

function rowsFrom(value: unknown): SourceRow[] {
  return Array.isArray(value)
    ? value.filter(
        (row): row is SourceRow =>
          row !== null && typeof row === 'object' && !Array.isArray(row),
      )
    : [];
}

function stringIdsFrom(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
}

function dateValue(value: unknown): number | null {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return Number(value.replaceAll('-', ''));
  }
  return numberValue(value);
}

function dateString(value: unknown): string | null {
  const date = dateValue(value);
  if (date === null) {
    return null;
  }
  const valueString = String(date);
  return `${valueString.slice(0, 4)}-${valueString.slice(4, 6)}-${valueString.slice(6, 8)}`;
}

function requiredString(value: unknown): string {
  const result = stringValue(value);
  if (!result) {
    throw new Error('Cloudflare budget data is missing an id');
  }
  return result;
}

function optionalString(
  row: SourceRow,
  ...keys: string[]
): string | null | undefined {
  for (const key of keys) {
    if (Object.hasOwn(row, key)) {
      return row[key] === undefined ? undefined : stringValue(row[key]);
    }
  }
  return undefined;
}

function optionalNumber(
  row: SourceRow,
  ...keys: string[]
): number | null | undefined {
  for (const key of keys) {
    if (Object.hasOwn(row, key)) {
      return row[key] === undefined ? undefined : numberValue(row[key]);
    }
  }
  return undefined;
}

function optionalBoolean(
  row: SourceRow,
  ...keys: string[]
): boolean | undefined {
  for (const key of keys) {
    if (Object.hasOwn(row, key)) {
      return row[key] === undefined ? undefined : booleanValue(row[key]);
    }
  }
  return undefined;
}

function stringValue(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1;
}
