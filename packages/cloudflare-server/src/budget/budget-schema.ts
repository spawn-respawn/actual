const accountColumns = [
  'id',
  'name',
  'account_id',
  'balance_current',
  'balance_available',
  'balance_limit',
  'mask',
  'official_name',
  'type',
  'subtype',
  'bank',
  'sort_order',
  'offbudget',
  'closed',
  'tombstone',
  'account_sync_source',
  'last_reconciled',
  'last_sync',
  'bank_sync_status',
  'account_group_id',
] as const;

const categoryGroupColumns = [
  'id',
  'name',
  'is_income',
  'sort_order',
  'tombstone',
  'hidden',
] as const;

const categoryColumns = [
  'id',
  'name',
  'is_income',
  'category_group_id',
  'sort_order',
  'tombstone',
  'hidden',
  'goal_def',
  'cleanup_def',
  'template_settings',
] as const;

const payeeColumns = [
  'id',
  'name',
  'transfer_acct',
  'favorite',
  'learn_categories',
  'tombstone',
  'category',
] as const;

const transactionColumns = [
  'id',
  'account_id',
  'payee_id',
  'category_id',
  'amount',
  'description',
  'notes',
  'date',
  'financial_id',
  'type',
  'location',
  'error',
  'imported_description',
  'starting_balance_flag',
  'transferred_id',
  'sort_order',
  'is_parent',
  'is_child',
  'tombstone',
  'parent_id',
  'cleared',
  'pending',
  'reconciled',
  'schedule',
  'raw_synced_data',
] as const;

export const recordColumns = ['table_name', 'record_key', 'row_json'] as const;

export const coreTables = [
  {
    name: 'accounts',
    staging: 'budget_import_accounts',
    destination: 'budget_accounts',
    columns: accountColumns,
  },
  {
    name: 'category-groups',
    staging: 'budget_import_category_groups',
    destination: 'budget_category_groups',
    columns: categoryGroupColumns,
  },
  {
    name: 'categories',
    staging: 'budget_import_categories',
    destination: 'budget_categories',
    columns: categoryColumns,
  },
  {
    name: 'payees',
    staging: 'budget_import_payees',
    destination: 'budget_payees',
    columns: payeeColumns,
  },
  {
    name: 'transactions',
    staging: 'budget_import_transactions',
    destination: 'budget_transactions',
    columns: transactionColumns,
  },
] as const;

export type CoreTableName = (typeof coreTables)[number]['name'];

export const coreTableColumns = {
  accounts: accountColumns,
  categoryGroups: categoryGroupColumns,
  categories: categoryColumns,
  payees: payeeColumns,
  transactions: transactionColumns,
  records: recordColumns,
} as const;

export const additionalBudgetTables = [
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

export type AdditionalBudgetTable = (typeof additionalBudgetTables)[number];

export const replicaTables = [
  'budget_accounts',
  'budget_category_groups',
  'budget_categories',
  'budget_payees',
  'budget_transactions',
  'budget_records',
] as const;

export const replicaRowLimit = 100_000;
export const replicaByteLimit = 24 * 1024 * 1024;
