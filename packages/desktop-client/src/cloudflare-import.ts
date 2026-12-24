import { send } from '@actual-app/core/platform/client/connection';
import { captureException } from '@actual-app/core/platform/exceptions';

type SourceRow = Record<string, unknown>;

const IMPORT_BATCH_SIZE = 90;
const TOKEN_STORAGE_KEY = 'actual-cloudflare-token';
const ADDITIONAL_BUDGET_TABLES = [
  'created_budgets',
  'banks',
  'account_groups',
  'category_mapping',
  'payee_mapping',
  'payee_locations',
  'pending_transactions',
  'zero_budget_months',
  'zero_budgets',
  'reflect_budgets',
  'notes',
  'rules',
  'schedules',
  'schedules_next_date',
  'schedules_json_paths',
  'preferences',
  'transaction_filters',
  'custom_reports',
  'dashboard_pages',
  'dashboard',
  'cleanup_groups',
  'tags',
] as const;

export async function importCurrentBudgetToCloudflare(
  promptForToken: (message: string) => string | null,
): Promise<boolean> {
  if (!(await isCloudflareWorker())) {
    return false;
  }

  const token = getCloudflareToken(promptForToken);
  if (!token) {
    throw new Error('Cloudflare import cancelled');
  }
  await uploadBudgetTables(token, await readBudgetTables());
  return true;
}

export function isCloudflareHealthResponse(response: Response): boolean {
  return response.ok && response.headers.get('X-Actual-Cloudflare') === 'true';
}

export async function hasHostedCloudflareBudget(
  promptForToken: (message: string) => string | null,
): Promise<boolean> {
  if (!(await isCloudflareWorker())) {
    return false;
  }
  const token = getCloudflareToken(promptForToken);
  if (!token) {
    return false;
  }

  const response = await fetch('/budget/snapshot', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (response.status === 401) {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    return false;
  }
  return response.ok;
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

  try {
    const changes = normalizeTransactionChanges(name, args);
    if (changes) {
      await postMutation(
        '/budget/transactions/batch',
        token,
        withRevision(changes),
      );
      return;
    }

    const entityChanges = normalizeEntityChanges(name, args, result);
    if (entityChanges) {
      await postMutation(
        '/budget/entities/batch',
        token,
        withRevision(entityChanges),
      );
      return;
    }

    const tables = mutationTablesFor(name);
    if (tables) {
      await syncBudgetTables(token, tables);
      return;
    }

    await reconcileCurrentBudget(token);
  } catch (error) {
    captureException(error instanceof Error ? error : new Error(String(error)));
    await reconcileCurrentBudget(token).catch(reconciliationError => {
      captureException(
        reconciliationError instanceof Error
          ? reconciliationError
          : new Error(String(reconciliationError)),
      );
    });
  }
}

async function postMutation(
  path: string,
  token: string,
  changes: unknown,
): Promise<void> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(changes),
      });
      if (response.ok) {
        const result = (await response.json()) as { revision?: unknown };
        if (typeof result.revision === 'number') {
          cloudflareRevision = result.revision;
        }
        return;
      }
      lastError = new Error(
        `Cloudflare mutation sync failed (${response.status})`,
      );
      if (response.status < 500 && response.status !== 409) break;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
  }
  throw lastError ?? new Error('Cloudflare mutation sync failed');
}

function withRevision<T extends object>(changes: T): T & { revision?: number } {
  return cloudflareRevision === undefined
    ? changes
    : { ...changes, revision: cloudflareRevision };
}

type CloudflareImportTable = { name: string; rows: SourceRow[] };

async function readBudgetTables(): Promise<CloudflareImportTable[]> {
  return [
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
    ...(await Promise.all(
      ADDITIONAL_BUDGET_TABLES.map(async name => ({
        name,
        rows: await queryTable(name),
      })),
    )),
  ];
}

async function uploadBudgetTables(
  token: string,
  tables: CloudflareImportTable[],
): Promise<void> {
  const importId = crypto.randomUUID();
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
      tables?: Record<string, number>;
    };
    revision?: number;
  };
  const expectedCounts = {
    accounts: tables[0].rows.length,
    categoryGroups: tables[1].rows.length,
    categories: tables[2].rows.length,
    payees: tables[3].rows.length,
    transactions: tables[4].rows.length,
  };
  const expectedTableCounts = Object.fromEntries(
    tables
      .slice(5)
      .filter(table => table.rows.length > 0)
      .map(table => [table.name, table.rows.length]),
  );
  if (
    JSON.stringify(result.counts) !==
    JSON.stringify({ ...expectedCounts, tables: expectedTableCounts })
  ) {
    throw new Error('Cloudflare import verification failed');
  }
  if (typeof result.revision === 'number') {
    cloudflareRevision = result.revision;
  }
}

export function mutationTablesFor(name: string): string[] | null {
  if (name === 'account-unlink') return ['accounts'];
  if (name.startsWith('account-group-')) return ['account_groups'];
  if (name === 'categories-sort') return ['categories'];
  if (name === 'notes-save' || name === 'notes-save-undoable') {
    return ['notes'];
  }
  if (
    name === 'budget/store-note-templates' ||
    name === 'budget/store-note-cleanups'
  ) {
    return ['notes', 'categories'];
  }
  if (name.startsWith('budget/')) {
    return [
      'zero_budgets',
      'reflect_budgets',
      'zero_budget_months',
      'categories',
    ];
  }
  if (
    name === 'rule-add' ||
    name === 'rule-update' ||
    name === 'rule-delete' ||
    name === 'rule-delete-all' ||
    name === 'rule-add-payee-rename' ||
    name === 'rule-apply-actions' ||
    name === 'rules-run'
  ) {
    return name === 'rule-apply-actions' || name === 'rules-run'
      ? ['rules', 'transactions']
      : ['rules'];
  }
  if (
    name === 'filter-create' ||
    name === 'filter-update' ||
    name === 'filter-delete'
  ) {
    return ['transaction_filters'];
  }
  if (
    name === 'report/create' ||
    name === 'report/update' ||
    name === 'report/delete'
  ) {
    return ['custom_reports'];
  }
  if (name.startsWith('dashboard-')) {
    return ['dashboard_pages', 'dashboard'];
  }
  if (name === 'schedule/post-transaction') {
    return [
      'schedules',
      'schedules_next_date',
      'schedules_json_paths',
      'rules',
      'transactions',
    ];
  }
  if (name.startsWith('schedule/')) {
    return [
      'schedules',
      'schedules_next_date',
      'schedules_json_paths',
      'rules',
    ];
  }
  if (name.startsWith('tags-')) return ['tags', 'transactions'];
  if (name === 'preferences/save') return ['preferences'];
  if (name.startsWith('payee-location-')) return ['payee_locations'];
  if (
    name === 'transaction-move' ||
    name === 'transactions-merge' ||
    name === 'transactions-import' ||
    name === 'api/transactions-add' ||
    name === 'tools/fix-split-transactions'
  ) {
    return ['transactions'];
  }
  return null;
}

async function syncBudgetTables(
  token: string,
  tables: string[],
): Promise<void> {
  const unique = [...new Set(tables)];
  const importId = crypto.randomUUID();
  let replace = true;
  for (const table of unique) {
    const rows = await readTableRows(table);
    if (rows.length === 0) {
      if (replace) {
        await uploadRows(token, importId, table, [], true);
        replace = false;
      }
      continue;
    }
    for (const chunk of chunks(rows)) {
      await uploadRows(token, importId, table, chunk, replace);
      replace = false;
    }
  }
  if (replace) {
    await uploadRows(token, importId, unique[0], [], true);
  }
  const response = await fetch('/budget/import/tables/commit', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      importId,
      tables: unique,
      ...(cloudflareRevision === undefined
        ? {}
        : { revision: cloudflareRevision }),
    }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(
      body?.error ?? `Cloudflare table sync failed (${response.status})`,
    );
  }
  const result = (await response.json()) as { revision?: unknown };
  if (typeof result.revision === 'number') {
    cloudflareRevision = result.revision;
  }
}

async function readTableRows(table: string): Promise<SourceRow[]> {
  if (table === 'accounts') {
    return (await queryTable('accounts')).map(toAccount);
  }
  if (table === 'category-groups') {
    return (await queryTable('category_groups')).map(toCategoryGroup);
  }
  if (table === 'categories') {
    return (await queryTable('categories')).map(toCategory);
  }
  if (table === 'payees') {
    return (await queryTable('payees')).map(toPayee);
  }
  if (table === 'transactions') {
    return (await queryTable('transactions')).map(toTransaction);
  }
  return queryTable(table);
}

async function reconcileCurrentBudget(token: string): Promise<void> {
  await uploadBudgetTables(token, await readBudgetTables());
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
    cloudflareRevision = snapshot.revision;
    await send('budget-hydrate', {
      accounts: snapshot.accounts.map(toLocalAccount),
      categoryGroups: snapshot.categoryGroups.map(toLocalCategoryGroup),
      categories: snapshot.categories.map(toLocalCategory),
      payees: snapshot.payees.map(toLocalPayee),
      transactions: snapshot.transactions.map(toLocalTransaction),
      tables: snapshot.tables,
    });
    return true;
  } catch (error) {
    captureException(error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

let cloudflareWorker: boolean | undefined;
let cloudflareRevision: number | undefined;

export function resetCloudflareImportStateForTests(): void {
  cloudflareWorker = undefined;
  cloudflareRevision = undefined;
}
async function isCloudflareWorker(): Promise<boolean> {
  if (cloudflareWorker !== undefined) {
    return cloudflareWorker;
  }
  const response = await fetch('/health', { cache: 'no-store' });
  cloudflareWorker = isCloudflareHealthResponse(response);
  return cloudflareWorker;
}

function getCloudflareToken(
  promptForToken?: (message: string) => string | null,
): string | null {
  const token =
    localStorage.getItem(TOKEN_STORAGE_KEY) ??
    promptForToken?.('Enter the Cloudflare single-user token:');
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  }
  return token ?? null;
}

type CloudflareBudgetSnapshot = {
  accounts: SourceRow[];
  categoryGroups: SourceRow[];
  categories: SourceRow[];
  payees: SourceRow[];
  transactions: SourceRow[];
  tables: Record<string, SourceRow[]>;
  revision: number;
};

type CloudflareEntityChanges = {
  accounts?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string; transferId?: string | null }>;
  };
  categoryGroups?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string; transferId?: string | null }>;
  };
  categories?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string; transferId?: string | null }>;
  };
  payees?: {
    added?: SourceRow[];
    updated?: SourceRow[];
    deleted?: Array<{ id: string; transferId?: string | null }>;
  };
  accountCloses?: Array<{
    id: string;
    transferAccountId?: string | null;
    categoryId?: string | null;
    forced?: boolean;
  }>;
  accountMoves?: Array<{ id: string; targetId: string | null }>;
  categoryMoves?: Array<{
    id: string;
    groupId: string;
    targetId: string | null;
  }>;
  categoryGroupMoves?: Array<{ id: string; targetId: string | null }>;
  payeeMerges?: Array<{ targetId: string; mergeIds: string[] }>;
};

export function normalizeTransactionChanges(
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

export function normalizeEntityChanges(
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
  if (name === 'account-close') {
    return {
      accountCloses: [
        {
          id: requiredString(value.id),
          transferAccountId: optionalString(
            value,
            'transferAccountId',
            'transfer_account_id',
          ),
          categoryId: optionalString(value, 'categoryId', 'category'),
          forced: value.forced === true,
        },
      ],
    };
  }
  if (name === 'account-reopen') {
    return {
      accounts: {
        updated: [{ id: requiredString(value.id), closed: false }],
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
      categories: {
        deleted: [
          {
            id: requiredString(value.id),
            transferId: optionalString(value, 'transferId', 'transfer_id'),
          },
        ],
      },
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
      categoryGroups: {
        deleted: [
          {
            id: requiredString(value.id),
            transferId: optionalString(value, 'transferId', 'transfer_id'),
          },
        ],
      },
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
    accountSyncSource: stringValue(row.account_sync_source),
    lastReconciled: stringValue(row.last_reconciled),
    lastSync: stringValue(row.last_sync),
    bankSyncStatus: stringValue(row.bank_sync_status),
    accountGroupId: stringValue(row.account_group_id),
  };
}

function toCategoryGroup(row: SourceRow) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name) ?? '',
    isIncome: booleanValue(row.is_income),
    sortOrder: numberValue(row.sort_order),
    tombstone: booleanValue(row.tombstone),
    hidden: booleanValue(row.hidden),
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
    hidden: booleanValue(row.hidden),
    goalDef: stringValue(row.goal_def),
    cleanupDef: stringValue(row.cleanup_def),
    templateSettings: stringValue(row.template_settings),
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
    category: stringValue(row.category),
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
    accountSyncSource: optionalString(
      row,
      'account_sync_source',
      'accountSyncSource',
    ),
    lastReconciled: optionalString(row, 'last_reconciled', 'lastReconciled'),
    lastSync: optionalString(row, 'last_sync', 'lastSync'),
    bankSyncStatus: optionalString(row, 'bank_sync_status', 'bankSyncStatus'),
    accountGroupId: optionalString(row, 'account_group_id', 'accountGroupId'),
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
    hidden: optionalBoolean(row, 'hidden'),
    goalDef: optionalString(row, 'goal_def', 'goalDef'),
    cleanupDef: optionalString(row, 'cleanup_def', 'cleanupDef'),
    templateSettings: optionalString(
      row,
      'template_settings',
      'templateSettings',
    ),
  };
}

function toCategoryGroupUpdate(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: optionalString(row, 'name'),
    isIncome: optionalBoolean(row, 'is_income', 'isIncome'),
    sortOrder: optionalNumber(row, 'sort_order', 'sortOrder'),
    tombstone: optionalBoolean(row, 'tombstone'),
    hidden: optionalBoolean(row, 'hidden'),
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
    category: optionalString(row, 'category'),
  };
}

function toTransaction(row: SourceRow) {
  return {
    id: stringValue(row.id),
    accountId: stringValue(row.acct ?? row.account),
    payeeId: stringValue(row.payee_id ?? row.payee ?? row.description),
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
    parentId: stringValue(row.parent_id),
    cleared: booleanValue(row.cleared),
    pending: booleanValue(row.pending),
    reconciled: booleanValue(row.reconciled),
    schedule: stringValue(row.schedule),
    rawSyncedData: stringValue(row.raw_synced_data),
  };
}

function toTransactionPatch(row: SourceRow) {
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
    parentId: stringValue(row.parent_id),
    cleared: booleanValue(row.cleared),
    pending: booleanValue(row.pending),
    reconciled: booleanValue(row.reconciled),
    schedule: stringValue(row.schedule),
    rawSyncedData: stringValue(row.raw_synced_data),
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
    account_sync_source: stringValue(row.accountSyncSource),
    last_reconciled: stringValue(row.lastReconciled),
    last_sync: stringValue(row.lastSync),
    bank_sync_status: stringValue(row.bankSyncStatus),
    account_group_id: stringValue(row.accountGroupId),
  };
}

function toLocalCategoryGroup(row: SourceRow) {
  return {
    id: requiredString(row.id),
    name: stringValue(row.name) ?? '',
    is_income: booleanValue(row.isIncome) ? 1 : 0,
    sort_order: numberValue(row.sortOrder),
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
    hidden: booleanValue(row.hidden) ? 1 : 0,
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
    hidden: booleanValue(row.hidden) ? 1 : 0,
    goal_def: stringValue(row.goalDef),
    cleanup_def: stringValue(row.cleanupDef),
    template_settings: stringValue(row.templateSettings),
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
    category: stringValue(row.category),
  };
}

function toLocalTransaction(row: SourceRow) {
  return {
    id: requiredString(row.id),
    acct: requiredString(row.accountId),
    category: stringValue(row.categoryId),
    amount: numberValue(row.amount) ?? 0,
    description: stringValue(row.payeeId),
    notes: stringValue(row.notes),
    date: dateValue(row.date),
    imported_id: stringValue(row.financialId),
    imported_description: stringValue(row.importedDescription),
    starting_balance_flag: booleanValue(row.startingBalanceFlag) ? 1 : 0,
    transferred_id: stringValue(row.transferredId),
    sort_order: numberValue(row.sortOrder),
    is_parent: booleanValue(row.isParent) ? 1 : 0,
    is_child: booleanValue(row.isChild) ? 1 : 0,
    tombstone: booleanValue(row.tombstone) ? 1 : 0,
    parent_id: stringValue(row.parentId),
    cleared: booleanValue(row.cleared) ? 1 : 0,
    pending: booleanValue(row.pending) ? 1 : 0,
    reconciled: booleanValue(row.reconciled) ? 1 : 0,
    schedule: stringValue(row.schedule),
    raw_synced_data: stringValue(row.rawSyncedData),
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
