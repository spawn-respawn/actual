import {
  currentMonth as getCurrentMonth,
  sheetForMonth,
} from '@actual-app/core/shared/months';
import { extractScheduleConds } from '@actual-app/core/shared/schedules';
import { amountToInteger } from '@actual-app/core/shared/util';
import type {
  CategoryGroupEntity,
  NoteEntity,
} from '@actual-app/core/types/models';
import type { GlobalPrefs } from '@actual-app/core/types/prefs';

import { groupRegisterRows, registerParams } from './astro-register-query';
import { linkedEntryPatch, registerChanges } from './astro-register-write';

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

  async function readNote(id: unknown) {
    if (typeof id !== 'string') throw new Error('Missing note id');
    const response = await budgetRequest(`notes?id=${encodeURIComponent(id)}`);
    const { note }: { note: NoteEntity | null } = await response.json();
    return note;
  }

  const bindingQueries = new Map<string, Record<string, unknown>>();
  async function runRegisterQuery(query: Record<string, unknown>) {
    const params = registerParams(query);
    const response = await budgetRequest(`register?${params}`);
    const { data } = await response.json();
    return {
      data: Array.isArray(data) ? groupRegisterRows(data) : data,
      dependencies: ['transactions'],
    };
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
      case 'transactions-batch-update': {
        const patch = linkedEntryPatch(args);
        const handled =
          patch &&
          (await write('linked-entry', 'PATCH', patch, ['transactions']))
            .handled;
        if (!handled) {
          await write('transactions/batch', 'POST', registerChanges(args), [
            'transactions',
          ]);
        }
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
      case 'preferences/get':
        return { budgetType: (await readMonth(currentMonth)).budget.mode };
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
            throw new Error('Resetting a schedule is not supported');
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
      case 'schedule/skip-next-date':
        throw new Error(
          'Skipping schedule occurrences is not supported in D1 mode',
        );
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
      case 'query': {
        if (args.table === 'transactions') return runRegisterQuery(args);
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
