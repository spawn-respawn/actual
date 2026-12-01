type Field = {
  type: string;
  ref?: string;
};

type TableSchema = Record<string, Field>;

function field(type: string, ref?: string): Field {
  return ref ? { type, ref } : { type };
}

const id = (ref?: string) => field('id', ref);
const text = () => field('string');
const integer = () => field('integer');
const float = () => field('float');
const boolean = () => field('boolean');
const json = () => field('json');
const tombstone = () => ({ tombstone: boolean() });

export const aqlSchema = {
  transactions: {
    id: id(),
    is_parent: boolean(),
    is_child: boolean(),
    parent_id: id(),
    account: id('accounts'),
    category: id('categories'),
    amount: integer(),
    payee: id('payees'),
    notes: text(),
    date: field('date'),
    imported_id: text(),
    error: json(),
    imported_payee: text(),
    starting_balance_flag: boolean(),
    transfer_id: id(),
    sort_order: float(),
    cleared: boolean(),
    reconciled: boolean(),
    tombstone: boolean(),
    schedule: id('schedules'),
    raw_synced_data: text(),
  },
  payees: {
    id: id(),
    name: text(),
    transfer_acct: id('accounts'),
    ...tombstone(),
    favorite: boolean(),
    learn_categories: boolean(),
  },
  accounts: {
    id: id(),
    name: text(),
    offbudget: boolean(),
    closed: boolean(),
    sort_order: float(),
    ...tombstone(),
    account_id: text(),
    official_name: text(),
    account_sync_source: text(),
    last_reconciled: text(),
    last_sync: text(),
    bank_sync_status: text(),
    account_group_id: id('account_groups'),
  },
  account_groups: {
    id: id(),
    name: text(),
    sort_order: float(),
    ...tombstone(),
  },
  categories: {
    id: id(),
    name: text(),
    is_income: boolean(),
    hidden: boolean(),
    group: id('category_groups'),
    goal_def: text(),
    cleanup_def: text(),
    template_settings: json(),
    sort_order: float(),
    ...tombstone(),
  },
  category_groups: {
    id: id(),
    name: text(),
    is_income: boolean(),
    hidden: boolean(),
    sort_order: float(),
    ...tombstone(),
  },
  cleanup_groups: { id: id(), name: text(), ...tombstone() },
  schedules: {
    id: id(),
    name: text(),
    rule: id('rules'),
    next_date: field('date'),
    completed: boolean(),
    posts_transaction: boolean(),
    custom_upcoming_length: text(),
    ...tombstone(),
    sort_order: float(),
    _payee: id('payees'),
    _account: id('accounts'),
    _amount: field('json/fallback'),
    _amountOp: text(),
    _date: field('json/fallback'),
    _conditions: json(),
    _actions: json(),
    _has_splits: boolean(),
  },
  rules: {
    id: id(),
    stage: text(),
    conditions_op: text(),
    conditions: json(),
    actions: json(),
    ...tombstone(),
  },
  notes: { id: id(), note: text() },
  preferences: { id: id(), value: text() },
  transaction_filters: {
    id: id(),
    name: text(),
    conditions_op: text(),
    conditions: json(),
    ...tombstone(),
  },
  custom_reports: {
    id: id(),
    name: text(),
    start_date: text(),
    end_date: text(),
    date_static: integer(),
    date_range: text(),
    mode: text(),
    group_by: text(),
    sort_by: text(),
    balance_type: text(),
    show_empty: integer(),
    show_offbudget: integer(),
    show_hidden: integer(),
    show_uncategorized: integer(),
    trim_intervals: integer(),
    show_trend_lines: integer(),
    include_current: integer(),
    graph_type: text(),
    conditions: json(),
    conditions_op: text(),
    metadata: json(),
    interval: text(),
    color_scheme: json(),
    ...tombstone(),
  },
  reflect_budgets: {
    id: id(),
    month: integer(),
    category: text(),
    amount: integer(),
    carryover: integer(),
    goal: integer(),
    long_goal: integer(),
  },
  zero_budgets: {
    id: id(),
    month: integer(),
    category: field('string', 'categories'),
    amount: integer(),
    carryover: integer(),
    goal: integer(),
    long_goal: integer(),
  },
  dashboard_pages: { id: id(), name: text(), ...tombstone() },
  dashboard: {
    id: id(),
    dashboard_page_id: id('dashboard_pages'),
    type: text(),
    width: integer(),
    height: integer(),
    x: integer(),
    y: integer(),
    meta: json(),
    ...tombstone(),
  },
  payee_locations: {
    id: id(),
    payee_id: id('payees'),
    latitude: float(),
    longitude: float(),
    created_at: integer(),
    ...tombstone(),
  },
} satisfies Record<string, TableSchema>;

export type AqlTableName = keyof typeof aqlSchema & string;

const defaultOrders: Partial<
  Record<AqlTableName, Array<string | Record<string, unknown>>>
> = {
  transactions: [
    { date: 'desc' },
    'starting_balance_flag',
    { sort_order: 'desc' },
    'id',
  ],
  category_groups: ['is_income', 'sort_order', 'id'],
  categories: ['sort_order', 'id'],
  payees: [
    { $condition: { transfer_acct: null }, $dir: 'desc' },
    { $nocase: '$name' },
  ],
  accounts: ['sort_order', 'name'],
  account_groups: ['sort_order', 'id'],
  schedules: [{ $condition: { completed: true } }, 'next_date'],
};

export function customizeAqlQuery<
  T extends { table: string; orderExpressions: unknown[] },
>(query: T): T {
  if (query.orderExpressions.length > 0) {
    return { ...query, orderExpressions: [...query.orderExpressions, 'id'] };
  }
  const orders = defaultOrders[query.table as AqlTableName];
  return orders ? { ...query, orderExpressions: orders } : query;
}
