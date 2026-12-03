import {
  currentMonth as getCurrentMonth,
  sheetForMonth,
} from '@actual-app/core/shared/months';
import { extractScheduleConds } from '@actual-app/core/shared/schedules';
import { extractTagsForFilter } from '@actual-app/core/shared/tags';
import { amountToInteger } from '@actual-app/core/shared/util';
import type {
  CategoryGroupEntity,
  NoteEntity,
} from '@actual-app/core/types/models';
import type { GlobalPrefs } from '@actual-app/core/types/prefs';

import {
  clearAstroBudgetReads,
  reuseAstroBudgetRead,
} from './astro-budget-cache';
import { groupRegisterRows, registerParams } from './astro-register-query';
import { registerChanges } from './astro-register-write';

const aqlTables = new Set([
  'transactions',
  'payees',
  'accounts',
  'account_groups',
  'categories',
  'category_groups',
  'cleanup_groups',
  'schedules',
  'rules',
  'notes',
  'preferences',
  'transaction_filters',
  'custom_reports',
  'reflect_budgets',
  'zero_budgets',
  'dashboard_pages',
  'dashboard',
  'payee_locations',
]);

type Amounts = { budgeted: number; balance: number; activity: number };
type BudgetMonth = {
  month: string;
  mode: 'tracking' | 'envelope';
  groups: Array<{
    id: string;
    name: string;
    income: number;
    hidden: number;
    totals: Amounts;
    categories: Array<
      Amounts & {
        id: string;
        name: string;
        income: number;
        hidden: number;
        carryover: boolean;
      }
    >;
  }>;
  totals: Amounts;
  summary: {
    income: number;
    available?: number;
    lastMonthOverspent?: number;
    held?: number;
    buffered?: number;
    toBudget?: number;
    fromLastMonth?: number;
    budgetedIncome?: number;
    budgetedSavings?: number;
    actualSavings?: number;
  };
};

function toCells(budget: BudgetMonth) {
  const { totals, summary, groups } = budget;
  const values = new Map<string, number | null>([
    [
      'total-budgeted',
      budget.mode === 'envelope' ? -totals.budgeted : totals.budgeted,
    ],
    ['total-spent', totals.activity],
    ['total-leftover', totals.balance],
    ['total-income', summary.income],
    ['available-funds', summary.available ?? null],
    ['last-month-overspent', summary.lastMonthOverspent ?? null],
    ['buffered-selected', summary.held ?? null],
    ['buffered', summary.buffered ?? null],
    [
      'buffered-auto',
      groups
        .flatMap(group => group.categories)
        .reduce(
          (total, category) =>
            total +
            (category.income && category.carryover ? category.activity : 0),
          0,
        ),
    ],
    ['from-last-month', summary.fromLastMonth ?? null],
    ['to-budget', summary.toBudget ?? null],
    ['total-budget-income', summary.budgetedIncome ?? null],
    ['total-saved', summary.budgetedSavings ?? null],
    ['real-saved', summary.actualSavings ?? null],
  ]);
  for (const group of groups) {
    values.set(`group-budget-${group.id}`, group.totals.budgeted);
    values.set(`group-sum-amount-${group.id}`, group.totals.activity);
    values.set(`group-leftover-${group.id}`, group.totals.balance);
    for (const category of group.categories) {
      values.set(`budget-${category.id}`, category.budgeted);
      values.set(`sum-amount-${category.id}`, category.activity);
      values.set(`leftover-${category.id}`, category.balance);
      values.set(`carryover-${category.id}`, Number(category.carryover));
    }
  }
  return values;
}

function toCategories(budget: BudgetMonth) {
  const grouped: CategoryGroupEntity[] = budget.groups.map(group => ({
    id: group.id,
    name: group.name,
    hidden: Boolean(group.hidden),
    is_income: Boolean(group.income),
    categories: group.categories.map(category => ({
      id: category.id,
      name: category.name,
      hidden: Boolean(category.hidden),
      is_income: Boolean(category.income),
      group: group.id,
    })),
  }));
  return { grouped, list: grouped.flatMap(group => group.categories ?? []) };
}

async function budgetRequest(path: string, options?: RequestInit) {
  const response = await fetch(`/api/budget/${path}`, options);
  if (!response.ok) {
    throw new Error(`Budget request failed (${response.status})`);
  }
  return response;
}

const uiKey = 'actual-d1-ui-prefs';

type Command = {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
};

// Implement the existing client connection protocol without starting a
// browser worker. Only supported budget commands may write to the server.
export function createAstroBudgetConnection() {
  const channel = new MessageChannel();
  const months = new Map<
    string,
    Promise<{ budget: BudgetMonth; cells: ReturnType<typeof toCells> }>
  >();
  const observedMonths = new Set<string>();
  let statementUpload: { path: string; contents: ArrayBuffer } | undefined;
  const currentMonth = getCurrentMonth();

  function readMonth(month: string) {
    const cached = months.get(month);
    if (cached) return cached;
    const request = budgetRequest(`month?month=${encodeURIComponent(month)}`)
      .then(async response => {
        const budget: BudgetMonth = await response.json();
        return { budget, cells: toCells(budget) };
      })
      .catch(error => {
        if (months.get(month) === request) months.delete(month);
        throw error;
      });
    months.set(month, request);
    return request;
  }

  function readPrefs(): GlobalPrefs {
    try {
      return JSON.parse(localStorage.getItem(uiKey) ?? '{}') ?? {};
    } catch {
      return {};
    }
  }

  async function refreshCells() {
    months.clear();
    const projections = await Promise.all([...observedMonths].map(readMonth));
    channel.port2.postMessage({
      type: 'push',
      name: 'cells-changed',
      args: projections.flatMap(budget =>
        [...budget.cells].map(([field, value]) => ({
          name: `${sheetForMonth(budget.budget.month)}!${field}`,
          value,
        })),
      ),
    });
  }

  async function write(
    path: string,
    method: string,
    data: Record<string, unknown>,
    tables = ['notes'],
  ) {
    const response = await budgetRequest(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    clearAstroBudgetReads();
    const result = response.status === 204 ? null : await response.json();
    if (result?.handled === false) return result;
    if (tables.includes('transactions') || tables.includes('accounts')) {
      const cells = await Promise.allSettled(
        [...bindingQueries].map(async ([name, query]) => {
          const { data } = await runRegisterQuery(query);
          return { name, value: typeof data === 'number' ? data : null };
        }),
      );
      channel.port2.postMessage({
        type: 'push',
        name: 'cells-changed',
        args: cells.flatMap(cell =>
          cell.status === 'fulfilled' ? [cell.value] : [],
        ),
      });
    }
    // The server has committed the write even if a subsequent refresh fails.
    await refreshCells().catch(() => undefined);
    channel.port2.postMessage({
      type: 'push',
      name: 'sync-event',
      args: { type: 'applied', tables },
    });
    return result;
  }

  function rowMatchesFilters(
    row: Record<string, unknown>,
    expressions: unknown[],
  ) {
    function matchesExpression(value: unknown): boolean {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
      }
      return Object.entries(value as Record<string, unknown>).every(
        ([key, condition]) => {
          if (key === '$and' || key === '$or') {
            if (!Array.isArray(condition)) return false;
            const matched = condition.map(matchesExpression);
            return key === '$and'
              ? matched.every(Boolean)
              : matched.some(Boolean);
          }
          const actual = key
            .split('.')
            .reduce<unknown>(
              (target, part) =>
                target && typeof target === 'object'
                  ? (target as Record<string, unknown>)[part]
                  : undefined,
              row,
            );
          if (
            condition &&
            typeof condition === 'object' &&
            !Array.isArray(condition)
          ) {
            const filters = condition as Record<string, unknown>;
            const transform = filters.$transform;
            const comparable =
              transform === '$lower' && typeof actual === 'string'
                ? actual.toLowerCase()
                : transform === '$neg' && typeof actual === 'number'
                  ? -actual
                  : actual;
            return Object.entries(filters).every(([op, expected]) => {
              if (op === '$transform') return true;
              const normalizedExpected =
                transform === '$lower' && typeof expected === 'string'
                  ? expected.toLowerCase()
                  : expected;
              if (op === '$eq' || op === '$is') {
                return comparable === normalizedExpected;
              }
              if (op === '$ne' || op === '$isNot') {
                return comparable !== normalizedExpected;
              }
              if (op === '$oneof' || op === '$in') {
                return (
                  Array.isArray(normalizedExpected) &&
                  normalizedExpected.includes(comparable)
                );
              }
              if (op === '$like' || op === '$notlike') {
                if (
                  typeof comparable !== 'string' ||
                  typeof normalizedExpected !== 'string'
                ) {
                  return false;
                }
                const escaped = normalizedExpected
                  .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                  .replaceAll('%', '.*')
                  .replaceAll('_', '.');
                const matched = new RegExp(`^${escaped}$`, 'i').test(
                  comparable,
                );
                return op === '$like' ? matched : !matched;
              }
              if (['$gt', '$gte', '$lt', '$lte'].includes(op)) {
                if (
                  typeof comparable === 'number' &&
                  typeof normalizedExpected === 'number'
                ) {
                  if (op === '$gt') return comparable > normalizedExpected;
                  if (op === '$gte') return comparable >= normalizedExpected;
                  if (op === '$lt') return comparable < normalizedExpected;
                  return comparable <= normalizedExpected;
                }
                if (
                  typeof comparable === 'string' &&
                  typeof normalizedExpected === 'string'
                ) {
                  if (op === '$gt') return comparable > normalizedExpected;
                  if (op === '$gte') return comparable >= normalizedExpected;
                  if (op === '$lt') return comparable < normalizedExpected;
                  return comparable <= normalizedExpected;
                }
                return false;
              }
              return false;
            });
          }
          return actual === condition;
        },
      );
    }
    return expressions.every(matchesExpression);
  }

  async function readNote(id: unknown) {
    if (typeof id !== 'string') throw new Error('Missing note id');
    const response = await budgetRequest(`notes?id=${encodeURIComponent(id)}`);
    const { note }: { note: NoteEntity | null } = await response.json();
    return note;
  }

  const bindingQueries = new Map<string, Record<string, unknown>>();
  function runAqlQuery(query: Record<string, unknown>) {
    const body = JSON.stringify({ query });
    return reuseAstroBudgetRead(`aql:${body}`, () => fetchAqlQuery(body));
  }

  async function fetchAqlQuery(body: string) {
    const response = await fetch('/api/budget/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(
        typeof error?.error === 'string'
          ? error.error
          : 'D1 report query failed',
      );
    }
    return response.json() as Promise<{
      data: unknown;
      dependencies: string[];
    }>;
  }

  async function runRegisterQuery(query: Record<string, unknown>) {
    const grouped =
      Array.isArray(query.groupExpressions) &&
      query.groupExpressions.length > 0;
    const tableOptions =
      query.tableOptions && typeof query.tableOptions === 'object'
        ? (query.tableOptions as Record<string, unknown>)
        : {};
    const nonInlineSplits =
      tableOptions.splits != null && tableOptions.splits !== 'inline';
    const selection = Array.isArray(query.selectExpressions)
      ? query.selectExpressions
      : [];
    const projected =
      selection.length > 0 &&
      !(selection.length === 1 && selection[0] === '*') &&
      query.calculation !== true;
    const sorted =
      Array.isArray(query.orderExpressions) &&
      query.orderExpressions.length > 0;
    if (grouped || projected || nonInlineSplits || sorted) {
      return runAqlQuery(query);
    }
    let params: URLSearchParams;
    try {
      params = registerParams(query);
    } catch {
      return runAqlQuery(query);
    }
    return reuseAstroBudgetRead(`register:${params}`, async () => {
      const response = await budgetRequest(`register?${params}`);
      const { data } = await response.json();
      return {
        data: Array.isArray(data) ? groupRegisterRows(data) : data,
        dependencies: ['transactions'],
      };
    });
  }

  async function handle({ name, args = {} }: Command) {
    const month = typeof args.month === 'string' ? args.month : currentMonth;
    switch (name) {
      case 'accounts-get':
      case 'payees-get': {
        const response = await budgetRequest(
          `register?kind=${name === 'accounts-get' ? 'accounts' : 'payees'}`,
        );
        return (await response.json()).data;
      }
      case 'tags-get': {
        const response = await budgetRequest('tags');
        return (await response.json()).result;
      }
      case 'tags-create':
      case 'tags-update':
      case 'tags-rename':
      case 'tags-delete':
      case 'tags-delete-all':
      case 'tags-hide-all':
      case 'tags-unhide-all':
      case 'tags-discover': {
        const actions = {
          'tags-create': 'create',
          'tags-update': 'update',
          'tags-rename': 'rename',
          'tags-delete': 'delete',
          'tags-delete-all': 'delete',
          'tags-hide-all': 'visibility',
          'tags-unhide-all': 'visibility',
          'tags-discover': 'discover',
        } as const;
        const response = await write(
          'tags',
          'POST',
          {
            ...args,
            action: actions[name],
            ids:
              name === 'tags-delete'
                ? [args.id]
                : Array.isArray(args)
                  ? args
                  : undefined,
            ...(actions[name] === 'visibility' && {
              hidden: name === 'tags-hide-all',
            }),
          },
          name === 'tags-rename' ? ['tags', 'transactions'] : ['tags'],
        );
        return name === 'tags-delete' ? args.id : response.result;
      }
      case 'payees-get-orphaned': {
        const response = await budgetRequest('register?kind=orphaned-payees');
        return (await response.json()).data;
      }
      case 'account-properties': {
        if (typeof args.id !== 'string' || !args.id) {
          throw new Error('Expected an account id');
        }
        const query = new URLSearchParams({ account: args.id });
        const [balance, numTransactions] = await Promise.all(
          ['sum', 'count'].map(async kind => {
            const response = await budgetRequest(
              `register?${query}&kind=${kind}`,
            );
            return (await response.json()).data;
          }),
        );
        return { balance, numTransactions };
      }
      case 'account-create': {
        if (typeof args.balance !== 'number') {
          throw new Error('Invalid opening balance');
        }
        const { id }: { id: string } = await write(
          'accounts',
          'POST',
          {
            name: args.name,
            balance: amountToInteger(args.balance),
            offBudget: args.offBudget ?? false,
          },
          ['accounts', 'transactions'],
        );
        return id;
      }
      case 'account-update':
      case 'account-reopen':
        return write(
          'entities/batch',
          'POST',
          {
            accounts: {
              updated: [
                {
                  id: args.id,
                  ...(name === 'account-reopen'
                    ? { closed: false }
                    : { name: args.name, offbudget: args.offbudget }),
                },
              ],
            },
          },
          ['accounts', 'transactions'],
        );
      case 'account-move':
        return write(
          'entities/batch',
          'POST',
          { accountMoves: [{ id: args.id, targetId: args.targetId }] },
          ['accounts'],
        );
      case 'account-close':
        return write(
          'entities/batch',
          'POST',
          {
            accountCloses: [
              {
                id: args.id,
                transferAccountId: args.transferAccountId,
                categoryId: args.categoryId,
                forced: args.forced,
              },
            ],
          },
          ['accounts', 'transactions'],
        );
      case 'payee-create': {
        if (typeof args.name !== 'string' || !args.name.trim()) {
          throw new Error('Invalid payee name');
        }
        const id = crypto.randomUUID();
        await write(
          'entities/batch',
          'POST',
          {
            payees: {
              added: [
                {
                  id,
                  name: args.name.trim(),
                  transferAccountId: null,
                  favorite: false,
                  learnCategories: false,
                  tombstone: false,
                },
              ],
            },
          },
          ['payees'],
        );
        return id;
      }
      case 'payees-batch-change': {
        function payeeRows(value: unknown) {
          if (!Array.isArray(value)) return [];
          return value.map((row: Record<string, unknown>) => ({
            id: row.id,
            name: row.name,
            transferAccountId: row.transfer_acct,
            favorite: row.favorite,
            learnCategories: row.learn_categories,
            category: row.category,
          }));
        }
        return write(
          'entities/batch',
          'POST',
          {
            payees: {
              added: payeeRows(args.added).map(row => ({
                ...row,
                transferAccountId: row.transferAccountId ?? null,
                favorite: row.favorite ?? false,
                learnCategories: row.learnCategories ?? false,
              })),
              updated: payeeRows(args.updated),
              deleted: payeeRows(args.deleted).map(({ id }) => ({ id })),
            },
          },
          ['payees', 'transactions'],
        );
      }
      case 'payees-merge':
        return write(
          'entities/batch',
          'POST',
          {
            payeeMerges: [{ targetId: args.targetId, mergeIds: args.mergeIds }],
          },
          ['payees', 'transactions', 'rules', 'payee_mapping'],
        );
      case 'undo':
      case 'redo':
        return write('history', 'POST', { action: name }, [
          'transactions',
          'accounts',
          'payees',
        ]);
      case 'upload-file-web': {
        if (
          typeof args.filename !== 'string' ||
          !(args.contents instanceof ArrayBuffer)
        ) {
          throw new Error('Invalid statement file');
        }
        statementUpload = {
          path: `/uploads/${args.filename}`,
          contents: args.contents,
        };
        return null;
      }
      case 'transactions-parse-file': {
        if (
          !statementUpload ||
          args.filepath !== statementUpload.path ||
          statementUpload.contents.byteLength > 2_000_000
        ) {
          return {
            errors: [
              {
                message: 'Choose a statement file no larger than 2 MB',
                internal: '',
              },
            ],
          };
        }
        const response = await fetch('/api/budget/statement?parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: statementUpload.path,
            contents: new TextDecoder().decode(statementUpload.contents),
            options: args.options ?? {},
          }),
        });
        if (!response.ok) {
          return {
            errors: [
              { message: 'Could not parse the statement file', internal: '' },
            ],
          };
        }
        return response.json();
      }
      case 'transactions-import':
      case 'api/transactions-add': {
        const body = {
          account: args.accountId,
          rows: args.transactions,
          preview: args.isPreview === true,
          reconcile: name === 'transactions-import',
          reimportDeleted: Boolean(
            (args.opts as { reimportDeleted?: boolean } | undefined)
              ?.reimportDeleted,
          ),
        };
        if (body.preview) {
          const response = await budgetRequest('statement', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          return response.json();
        }
        return write('statement', 'POST', body, ['transactions']);
      }
      case 'transactions-batch-update': {
        await write('transactions/batch', 'POST', registerChanges(args), [
          'transactions',
        ]);
        return { added: [], updated: [], deleted: [] };
      }
      case 'get-earliest-transaction':
      case 'get-latest-transaction': {
        const unit =
          name === 'get-earliest-transaction' ? 'earliest' : 'latest';
        const response = await budgetRequest(`report-balances?unit=${unit}`);
        return (await response.json()).data;
      }
      case 'get-server-url':
      case 'subscribe-get-user':
        return null;
      case 'load-global-prefs':
        return readPrefs();
      case 'save-global-prefs':
        localStorage.setItem(
          uiKey,
          JSON.stringify({ ...readPrefs(), ...args }),
        );
        return null;
      case 'get-budget-bounds':
        return { start: '1900-01', end: '2099-12' };
      case 'load-prefs':
        return { id: 'astro-d1' };
      case 'preferences/get':
        return (await budgetRequest('preferences')).json();
      case 'preferences/save':
        return write('preferences', 'PUT', args, ['preferences']);
      case 'reset-budget-cache':
        return refreshCells();
      case 'get-categories':
        return toCategories((await readMonth(currentMonth)).budget);
      case 'category-create':
      case 'category-group-create': {
        const entity = name === 'category-create' ? 'category' : 'group';
        const { id }: { id: string } = await write('categories', 'POST', {
          operation: 'create',
          entity,
          name: args.name,
          groupId: args.groupId,
          hidden: args.hidden,
        });
        return id;
      }
      case 'category-update':
      case 'category-group-update':
        return write('categories', 'POST', {
          operation: 'update',
          entity: name === 'category-update' ? 'category' : 'group',
          id: args.id,
          name: args.name,
          hidden: args.hidden,
        });
      case 'category-move':
        return write(
          'entities/batch',
          'POST',
          {
            categoryMoves: [
              {
                id: args.id,
                groupId: args.groupId,
                targetId: args.targetId ?? null,
              },
            ],
          },
          ['categories'],
        );
      case 'category-group-move':
        return write(
          'entities/batch',
          'POST',
          {
            categoryGroupMoves: [
              { id: args.id, targetId: args.targetId ?? null },
            ],
          },
          ['category_groups'],
        );
      case 'category-delete':
      case 'category-group-delete':
        return write('categories', 'POST', {
          operation: 'delete',
          entity: name === 'category-delete' ? 'category' : 'group',
          id: args.id,
          transferId: args.transferId,
        });
      case 'notes-get':
        return readNote(args.id);
      case 'notes-save':
        return write('notes', 'PUT', { id: args.id, note: args.note });
      case 'envelope-budget-month':
      case 'tracking-budget-month': {
        const { cells } = await readMonth(month);
        return [...cells].map(([field, value]) => ({
          name: `${sheetForMonth(month)}!${field}`,
          value,
        }));
      }
      case 'get-cell': {
        const { sheetName, name: field } = args;
        if (typeof sheetName !== 'string' || typeof field !== 'string') {
          throw new Error('Expected a spreadsheet and cell name');
        }
        const key = `${sheetName}!${field}`;
        const query = bindingQueries.get(key);
        if (query) {
          const { data } = await runRegisterQuery(query);
          return { name: key, value: typeof data === 'number' ? data : null };
        }
        const match = /^budget(\d{4})(\d{2})$/.exec(sheetName);
        if (!match) {
          return { name: `${sheetName}!${field}`, value: null };
        }
        const month = `${match[1]}-${match[2]}`;
        observedMonths.add(month);
        const { cells } = await readMonth(month);
        return {
          name: `${sheetName}!${field}`,
          value: cells.get(field) ?? null,
        };
      }
      case 'budget/budget-amount':
        return write('allocation', 'PUT', {
          ...args,
          month,
          mode: (await readMonth(month)).budget.mode,
        });
      case 'budget/copy-previous-month':
      case 'budget/copy-single-month':
      case 'budget/copy-until-year-end':
      case 'budget/set-zero':
      case 'budget/set-3month-avg':
      case 'budget/set-6month-avg':
      case 'budget/set-12month-avg':
      case 'budget/set-n-month-avg':
      case 'budget/hold-for-next-month':
      case 'budget/reset-hold':
      case 'budget/set-carryover':
      case 'budget/reset-income-carryover': {
        const actions = {
          'budget/copy-previous-month': 'copy',
          'budget/copy-single-month': 'copy',
          'budget/copy-until-year-end': 'copy-year',
          'budget/set-zero': 'zero',
          'budget/set-3month-avg': 'average',
          'budget/set-6month-avg': 'average',
          'budget/set-12month-avg': 'average',
          'budget/set-n-month-avg': 'average',
          'budget/hold-for-next-month': 'hold',
          'budget/reset-hold': 'reset-hold',
          'budget/set-carryover': 'carryover',
          'budget/reset-income-carryover': 'reset-income',
        } as const;
        return write(
          'actions',
          'POST',
          {
            ...args,
            month:
              typeof args.startMonth === 'string' ? args.startMonth : month,
            action: actions[name],
            count:
              name === 'budget/set-n-month-avg'
                ? args.N
                : name === 'budget/set-3month-avg'
                  ? 3
                  : name === 'budget/set-6month-avg'
                    ? 6
                    : name === 'budget/set-12month-avg'
                      ? 12
                      : undefined,
          },
          ['zero_budgets', 'reflect_budgets', 'zero_budget_months'],
        );
      }
      case 'budget/transfer-category':
        return write('move', 'POST', {
          month,
          from: args.from,
          to: args.to,
          amount: args.amount,
        });
      case 'budget/cover-overspending':
        return write('move', 'POST', {
          month,
          from: args.from,
          to: args.to,
          amount: args.amount,
          action: 'cover',
        });
      case 'budget/cover-overbudgeted':
        return write('move', 'POST', {
          month,
          from: args.category,
          to: 'to-budget',
          amount: args.amount,
          action: 'cover',
        });
      case 'budget/transfer-available': {
        const amount = Number(args.amount);
        return write('move', 'POST', {
          month,
          from: amount < 0 ? args.category : 'to-budget',
          to: amount < 0 ? 'to-budget' : args.category,
          amount: Math.abs(amount),
        });
      }
      case 'filter-create':
      case 'filter-update':
      case 'filter-delete': {
        const action =
          name === 'filter-create'
            ? 'create'
            : name === 'filter-update'
              ? 'update'
              : 'delete';
        return write('filters', 'POST', { action, filter: args });
      }
      case 'dashboard-create':
      case 'dashboard-delete':
      case 'dashboard-rename':
      case 'dashboard-update':
      case 'dashboard-update-widget':
      case 'dashboard-reset':
      case 'dashboard-add-widget':
      case 'dashboard-remove-widget':
      case 'dashboard-copy-widget': {
        const actionMap: Record<string, string> = {
          'dashboard-create': 'create-page',
          'dashboard-delete': 'delete-page',
          'dashboard-rename': 'rename-page',
          'dashboard-update': 'update-widgets',
          'dashboard-update-widget': 'update-widget',
          'dashboard-reset': 'reset-page',
          'dashboard-add-widget': 'add-widget',
          'dashboard-remove-widget': 'remove-widget',
          'dashboard-copy-widget': 'copy-widget',
        };
        const body =
          name === 'dashboard-create'
            ? { name: args.name }
            : name === 'dashboard-delete' ||
                name === 'dashboard-reset' ||
                name === 'dashboard-remove-widget'
              ? { id: args }
              : name === 'dashboard-rename'
                ? args
                : name === 'dashboard-update'
                  ? { widgets: args }
                  : name === 'dashboard-update-widget' ||
                      name === 'dashboard-add-widget'
                    ? { widget: args }
                    : args;
        return write('dashboard', 'POST', { action: actionMap[name], ...body });
      }
      case 'report/get': {
        const response = await fetch('/api/budget/reports');
        if (!response.ok) throw new Error('Could not load custom reports');
        return ((await response.json()) as { data: unknown[] }).data;
      }
      case 'report/create':
      case 'report/update':
      case 'report/delete': {
        const action =
          name === 'report/create'
            ? 'create'
            : name === 'report/update'
              ? 'update'
              : 'delete';
        const report = action === 'delete' ? args : args;
        return write('reports', 'POST', { action, report });
      }
      case 'schedule/get-upcoming-dates': {
        const response = await budgetRequest('schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
        });
        return ((await response.json()) as { result: string[] }).result;
      }
      case 'schedule/post-transaction': {
        const result = await write(
          'schedules',
          'PATCH',
          {
            id: args.id,
            action:
              args.today === true
                ? 'post-transaction-today'
                : 'post-transaction',
          },
          ['schedules', 'transactions'],
        );
        window.dispatchEvent(new Event('actual-d1-schedules-changed'));
        return result;
      }
      case 'schedule/create':
      case 'schedule/update': {
        const schedule = args.schedule;
        if (!schedule || typeof schedule !== 'object' || !('id' in schedule)) {
          throw new Error('Invalid schedule');
        }
        const scheduleData = schedule as Record<string, unknown>;
        if (name === 'schedule/update' && !Array.isArray(args.conditions)) {
          if (scheduleData.completed === true) {
            return write('schedules', 'PATCH', {
              id: scheduleData.id,
              action: 'complete',
            });
          }
          if (args.resetNextDate === true) {
            const result = await write(
              'schedules',
              'PATCH',
              { id: scheduleData.id, action: 'restart' },
              ['schedules'],
            );
            window.dispatchEvent(new Event('actual-d1-schedules-changed'));
            return result;
          }
          throw new Error(
            'Schedule conditions are required to edit a D1 schedule',
          );
        }
        const response = await fetch('/api/budget/schedules', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...scheduleData,
            conditions: args.conditions,
          }),
        });
        if (!response.ok) throw new Error('Could not save schedule');
        clearAstroBudgetReads();
        const result = (await response.json()) as { id: string };
        window.dispatchEvent(new Event('actual-d1-schedules-changed'));
        return result.id;
      }
      case 'schedule/delete': {
        const result = await write('schedules', 'PATCH', {
          id: args.id,
          action: 'delete',
        });
        window.dispatchEvent(new Event('actual-d1-schedules-changed'));
        return result;
      }
      case 'schedule/skip-next-date': {
        const result = await write(
          'schedules',
          'PATCH',
          {
            id: args.id,
            action: 'skip',
          },
          ['schedules'],
        );
        window.dispatchEvent(new Event('actual-d1-schedules-changed'));
        return result;
      }
      // Non-persistent feature queries used by the existing budget grid.
      case 'create-query': {
        const query = args.query;
        if (
          query &&
          typeof query === 'object' &&
          'table' in query &&
          query.table === 'transactions' &&
          typeof args.sheetName === 'string' &&
          typeof args.name === 'string'
        ) {
          bindingQueries.set(`${args.sheetName}!${args.name}`, query);
        }
        return null;
      }
      case 'app-focused':
        return null;
      case 'make-filters-from-conditions': {
        if (!Array.isArray(args.conditions)) {
          throw new Error('Invalid report conditions');
        }
        const filters = args.conditions.flatMap(condition => {
          if (!condition || typeof condition !== 'object') return [];
          const item = condition as Record<string, unknown>;
          let field = typeof item.field === 'string' ? item.field : '';
          const op = typeof item.op === 'string' ? item.op : '';
          let value = item.value;
          if (field === 'category_group') field = 'category.group';
          if (field === 'parent') field = 'is_parent';
          if (field === 'transfer') field = 'transfer_id';
          if (!field) return [];
          if (field === 'transfer' && op === 'is') {
            return [
              value ? { transfer_id: { $ne: null } } : { transfer_id: null },
            ];
          }
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const data = value as Record<string, unknown>;
            if ('value' in data) value = data.value;
            else if ('date' in data) value = data.date;
          }
          const originalValue = item.value;
          const period =
            (item.options as { month?: boolean } | undefined)?.month === true
              ? 'month'
              : originalValue &&
                  typeof originalValue === 'object' &&
                  'type' in originalValue
                ? (originalValue as Record<string, unknown>).type
                : null;
          if (op === 'onBudget') return [{ 'account.offbudget': false }];
          if (op === 'offBudget') return [{ 'account.offbudget': true }];
          if (
            op === 'is' &&
            field === 'date' &&
            typeof value === 'string' &&
            (period === 'month' || period === 'year')
          ) {
            const start =
              period === 'month'
                ? `${value.slice(0, 7)}-01`
                : `${value.slice(0, 4)}-01-01`;
            const startDate = new Date(`${start}T00:00:00Z`);
            const endDate = new Date(startDate);
            if (period === 'month') {
              endDate.setUTCMonth(endDate.getUTCMonth() + 1);
            } else {
              endDate.setUTCFullYear(endDate.getUTCFullYear() + 1);
            }
            endDate.setUTCDate(endDate.getUTCDate() - 1);
            const iso = (date: Date) => date.toISOString().slice(0, 10);
            return [
              {
                $and: [
                  { date: { $gte: start } },
                  { date: { $lte: iso(endDate) } },
                ],
              },
            ];
          }
          if (
            op === 'isapprox' &&
            field === 'date' &&
            typeof value === 'string'
          ) {
            const approximate = new Date(`${value}T00:00:00Z`);
            const low = new Date(approximate);
            const high = new Date(approximate);
            low.setUTCDate(low.getUTCDate() - 2);
            high.setUTCDate(high.getUTCDate() + 2);
            return [
              {
                $and: [
                  { date: { $gte: low.toISOString().slice(0, 10) } },
                  { date: { $lte: high.toISOString().slice(0, 10) } },
                ],
              },
            ];
          }
          const applyNumberFilter = (operator: string, number: unknown) => {
            const options = item.options as Record<string, unknown> | undefined;
            if (typeof number !== 'number') {
              return { [field]: { [operator]: number } };
            }
            if (options?.outflow) {
              return {
                $and: [
                  { amount: { $lt: 0 } },
                  { [field]: { $transform: '$neg', [operator]: number } },
                ],
              };
            }
            if (options?.inflow) {
              return {
                $and: [
                  { amount: { $gt: 0 } },
                  { [field]: { [operator]: number } },
                ],
              };
            }
            return { [field]: { [operator]: number } };
          };
          if (
            op === 'isapprox' &&
            item.type === 'number' &&
            typeof value === 'number'
          ) {
            const threshold = Math.round(Math.abs(value) * 0.075);
            return [
              {
                $and: [
                  applyNumberFilter('$gte', value - threshold),
                  applyNumberFilter('$lte', value + threshold),
                ],
              },
            ];
          }
          if (op === 'is' || op === 'true') {
            if (op === 'is' && item.type === 'string' && value === '') {
              return [
                { $or: [{ [field]: { $eq: null } }, { [field]: { $eq: '' } }] },
              ];
            }
            if (op === 'is' && item.type === 'number') {
              return [applyNumberFilter('$eq', value)];
            }
            if (op === 'is' && item.type === 'string') {
              return [
                {
                  [field]: {
                    $transform: '$lower',
                    $eq:
                      typeof value === 'string' ? value.toLowerCase() : value,
                  },
                },
              ];
            }
            return [{ [field]: op === 'true' ? true : value }];
          }
          if (op === 'false') return [{ [field]: false }];
          if (op === 'isNot') {
            if (item.type === 'number') {
              return [applyNumberFilter('$ne', value)];
            }
            if (item.type === 'string') {
              return [
                {
                  [field]: {
                    $transform: '$lower',
                    $ne:
                      typeof value === 'string' ? value.toLowerCase() : value,
                  },
                },
              ];
            }
            return [{ [field]: { $ne: value } }];
          }
          if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
            const operator = `$${op}`;
            return [
              item.type === 'number'
                ? applyNumberFilter(operator, value)
                : { [field]: { [operator]: value } },
            ];
          }
          if (
            op === 'isbetween' &&
            value &&
            typeof value === 'object' &&
            'num1' in value &&
            typeof value.num1 === 'number' &&
            'num2' in value &&
            typeof value.num2 === 'number'
          ) {
            const lower = Math.min(value.num1, value.num2);
            const upper = Math.max(value.num1, value.num2);
            return [
              {
                $and: [
                  applyNumberFilter('$gte', lower),
                  applyNumberFilter('$lte', upper),
                ],
              },
            ];
          }
          if (op === 'matches' && typeof value === 'string') {
            const matchField = item.type === 'id' ? `${field}.name` : field;
            return [
              {
                [matchField]: {
                  ...(item.type === 'string' ? { $transform: '$lower' } : {}),
                  $regexp: value,
                },
              },
            ];
          }
          if (op === 'hasTags' || op === 'hasAnyTag') {
            const tags = extractTagsForFilter(
              typeof value === 'string' ? value : '',
            );
            if (tags.length === 0) return [{ id: null }];
            const expressions = tags.map(tag => {
              const escaped = tag
                .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                .replace(/\\\$/g, '[$]');
              return { [field]: { $regexp: `(?<!#)${escaped}([\\s#]|$)` } };
            });
            return [
              op === 'hasTags' ? { $and: expressions } : { $or: expressions },
            ];
          }
          if (op === 'contains' && typeof value === 'string') {
            return [
              {
                [field.includes('.') ||
                ['category', 'payee', 'account'].includes(field)
                  ? `${field}.name`
                  : field]: {
                  $transform: '$lower',
                  $like: `%${value.toLowerCase()}%`,
                },
              },
            ];
          }
          if (op === 'doesNotContain' && typeof value === 'string') {
            return [
              {
                [field.includes('.') ||
                ['category', 'payee', 'account'].includes(field)
                  ? `${field}.name`
                  : field]: {
                  $transform: '$lower',
                  $notlike: `%${value.toLowerCase()}%`,
                },
              },
            ];
          }
          if (op === 'oneOf' && Array.isArray(value)) {
            return value.length === 0
              ? [{ id: null }]
              : [
                  {
                    $or: value.map(entry => ({
                      [field]:
                        item.type === 'string' && typeof entry === 'string'
                          ? { $transform: '$lower', $eq: entry.toLowerCase() }
                          : { $eq: entry },
                    })),
                  },
                ];
          }
          if (op === 'notOneOf' && Array.isArray(value)) {
            return value.length === 0
              ? [{ id: null }]
              : [{ $and: value.map(entry => ({ [field]: { $ne: entry } })) }];
          }
          if (op === 'and' && Array.isArray(value)) return [{ $and: value }];
          throw new Error(`Unsupported D1 report condition: ${op}`);
        });
        return { filters, errors: [] };
      }
      case 'query': {
        if (args.table === 'transactions') return runRegisterQuery(args);
        if (
          typeof args.table === 'string' &&
          aqlTables.has(args.table) &&
          args.table !== 'schedules'
        ) {
          return runAqlQuery(args);
        }
        if (
          args.table === 'account_groups' ||
          args.table === 'zero_budgets' ||
          args.table === 'reflect_budgets' ||
          args.table === 'preferences' ||
          args.table === 'created_budgets'
        ) {
          const response = await fetch('/api/budget/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: args }),
          });
          if (!response.ok) throw new Error('Could not load D1 report data');
          const result = (await response.json()) as {
            data: Array<Record<string, unknown>>;
            dependencies: string[];
          };
          const filters = Array.isArray(args.filterExpressions)
            ? args.filterExpressions
            : [];
          let data = result.data.filter(row => rowMatchesFilters(row, filters));
          const selections = Array.isArray(args.selectExpressions)
            ? args.selectExpressions
            : [];
          if (selections.length > 0 && !selections.includes('*')) {
            const fields = selections.filter(
              (field): field is string => typeof field === 'string',
            );
            if (fields.length > 0) {
              data = data.map(row =>
                Object.fromEntries(fields.map(field => [field, row[field]])),
              );
            }
          }
          return { data, dependencies: result.dependencies };
        }
        if (args.table === 'accounts' || args.table === 'payees') {
          const response = await budgetRequest(`register?kind=${args.table}`);
          const { data } = (await response.json()) as {
            data: Array<Record<string, unknown>>;
          };
          return {
            data: data.filter(row =>
              rowMatchesFilters(
                row,
                Array.isArray(args.filterExpressions)
                  ? args.filterExpressions
                  : [],
              ),
            ),
            dependencies: [args.table],
          };
        }
        if (args.table === 'categories' || args.table === 'category_groups') {
          const response = await budgetRequest('categories');
          const { groups } = (await response.json()) as {
            groups: Array<
              Record<string, unknown> & {
                categories?: Array<Record<string, unknown>>;
              }
            >;
          };
          const tableOptions =
            args.tableOptions && typeof args.tableOptions === 'object'
              ? (args.tableOptions as Record<string, unknown>)
              : {};
          const includeCategories = tableOptions.categories !== 'none';
          const data =
            args.table === 'category_groups'
              ? groups.map(group => {
                  if (includeCategories) return group;
                  const { categories: _categories, ...basicGroup } = group;
                  return basicGroup;
                })
              : groups.flatMap(group =>
                  (group.categories ?? []).map(category => ({
                    ...category,
                    group: group.id,
                    is_income: category.is_income ?? group.is_income,
                  })),
                );
          return {
            data: data.filter(row =>
              rowMatchesFilters(
                row,
                Array.isArray(args.filterExpressions)
                  ? args.filterExpressions
                  : [],
              ),
            ),
            dependencies: [args.table],
          };
        }
        if (args.table === 'custom_reports') {
          const response = await fetch('/api/budget/reports');
          if (!response.ok) throw new Error('Could not load custom reports');
          const result = (await response.json()) as { data: unknown[] };
          return { ...result, dependencies: ['custom_reports'] };
        }
        if (args.table === 'dashboard' || args.table === 'dashboard_pages') {
          const response = await fetch(
            `/api/budget/dashboard?table=${args.table}`,
          );
          if (!response.ok) throw new Error('Could not load dashboard data');
          const result = (await response.json()) as { data: unknown[] };
          return { ...result, dependencies: [args.table] };
        }
        if (args.table === 'schedules') {
          const response = await fetch('/api/budget/schedules');
          if (!response.ok) throw new Error('Could not load schedules');
          const { data } = (await response.json()) as {
            data: Array<{
              id: string;
              schedule: string;
              rule: string;
              next_date: number | null;
              has_transaction: number;
            }>;
          };
          let schedules: Array<Record<string, unknown>>;
          try {
            schedules = data.map(row => {
              const saved = JSON.parse(row.schedule) as Record<string, unknown>;
              const rule = JSON.parse(row.rule) as {
                conditions?: string | unknown[];
                actions?: string | unknown[];
              };
              const conditions =
                typeof rule.conditions === 'string'
                  ? (JSON.parse(rule.conditions) as never[])
                  : ((rule.conditions ?? []) as never[]);
              const actions =
                typeof rule.actions === 'string'
                  ? (JSON.parse(rule.actions) as never[])
                  : ((rule.actions ?? []) as never[]);
              const { payee, account, amount, date } = extractScheduleConds(
                conditions as never,
              );
              return {
                ...saved,
                id: row.id,
                tombstone: false,
                rule: saved.rule ?? '',
                next_date: row.next_date
                  ? String(row.next_date).replace(
                      /^(\\d{4})(\\d{2})(\\d{2})$/,
                      '$1-$2-$3',
                    )
                  : '',
                completed: Boolean(saved.completed),
                posts_transaction: Boolean(saved.posts_transaction),
                _payee: payee?.value ?? '',
                _account: account?.value ?? '',
                _amount: amount?.value ?? 0,
                _amountOp: amount?.op ?? 'is',
                _date: date?.value ?? '',
                _conditions: conditions,
                _actions: actions,
                _has_transaction: Boolean(row.has_transaction),
              };
            });
          } catch (cause) {
            throw new Error('Could not parse D1 schedules', { cause });
          }
          const filters = Array.isArray(args.filterExpressions)
            ? (args.filterExpressions as Array<Record<string, unknown>>)
            : [];
          for (const filter of filters) {
            schedules = schedules.filter(schedule =>
              Object.entries(filter).every(([field, value]) => {
                if (field === '$and' && Array.isArray(value)) {
                  return value.every(
                    item =>
                      item &&
                      typeof item === 'object' &&
                      Object.entries(item).every(
                        ([key, expected]) =>
                          (schedule as Record<string, unknown>)[key] ===
                          expected,
                      ),
                  );
                }
                if (field === '$or' && Array.isArray(value)) {
                  return value.some(
                    item =>
                      item &&
                      typeof item === 'object' &&
                      Object.entries(item).every(
                        ([key, expected]) =>
                          (schedule as Record<string, unknown>)[key] ===
                          expected,
                      ),
                  );
                }
                return (schedule as Record<string, unknown>)[field] === value;
              }),
            );
          }
          const selectedFields = Array.isArray(args.select)
            ? args.select.filter(
                (field): field is string => typeof field === 'string',
              )
            : null;
          if (selectedFields) {
            schedules = schedules.map(
              schedule =>
                Object.fromEntries(
                  selectedFields.map(field => [
                    field,
                    (schedule as Record<string, unknown>)[field],
                  ]),
                ) as typeof schedule,
            );
          }
          return { data: schedules, dependencies: ['schedules'] };
        }
        if (args.table === 'transaction_filters') {
          const response = await fetch('/api/budget/filters');
          if (!response.ok) throw new Error('Could not load saved filters');
          const result = (await response.json()) as { data: unknown[] };
          return { ...result, dependencies: ['transaction_filters'] };
        }
        if (args.table !== 'notes') {
          throw new Error('Unsupported query in the D1 budget');
        }
        const id = Array.isArray(args.filterExpressions)
          ? args.filterExpressions[0]?.id
          : null;
        const note = await readNote(id);
        return { data: note ? [note] : [], dependencies: ['notes'] };
      }
      default:
        throw new Error(`Not supported in the D1 budget: ${name}`);
    }
  }

  channel.port2.onmessage = ({ data }: MessageEvent<Command>) => {
    if (!data.id) return;
    const id = data.id;
    void handle(data).then(
      result => channel.port2.postMessage({ type: 'reply', id, result }),
      error => channel.port2.postMessage({ type: 'reply', id, error }),
    );
  };
  channel.port2.postMessage({ type: 'connect' });
  return channel.port1;
}
