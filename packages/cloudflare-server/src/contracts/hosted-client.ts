import { Schema } from 'effect';

import {
  AccountPropertiesResponseSchema,
  AccountsResponseSchema,
  CategoriesResponseSchema,
  CategoryAutomationResponseSchema,
  CommonPayeesResponseSchema,
  DataResponseSchema,
  DryRunResponseSchema,
  MetadataResponseSchema,
  MustTransferResponseSchema,
  NoteResponseSchema,
  OrphanedPayeesResponseSchema,
  PayeesResponseSchema,
  PreferencesResponseSchema,
  ReportBalanceResponseSchema,
  SaveScheduleResponseSchema,
  ScheduleDatesResponseSchema,
  SchedulesResponseSchema,
  ServerInfoSchema,
  TagsResponseSchema,
  TemplateNotificationSchema,
} from './hosted-api';

export type HostedRequest = (
  path: string,
  options?: RequestInit,
) => Promise<Response>;

const decode = <A>(schema: Schema.Schema<A>, value: unknown): A =>
  Schema.decodeUnknownSync(schema)(value);

async function readJson<A>(
  request: HostedRequest,
  path: string,
  schema: Schema.Schema<A>,
  options?: RequestInit,
): Promise<A> {
  const response = await request(path, options);
  return decode(schema, await response.json());
}

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const patchJson = (body: unknown): RequestInit => ({
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function createHostedApiClient(request: HostedRequest) {
  const read = <A>(
    path: string,
    schema: Schema.Schema<A>,
    options?: RequestInit,
  ) => readJson(request, path, schema, options);

  return {
    getCategories: () => read('categories', CategoriesResponseSchema),
    mustCategoryTransfer: async (id: string) =>
      (
        await read(
          'categories',
          MustTransferResponseSchema,
          postJson({ action: 'must-transfer', id }),
        )
      ).data,
    getPreferences: () => read('preferences', PreferencesResponseSchema),
    getNote: async (id: string) =>
      (await read(`notes?id=${encodeURIComponent(id)}`, NoteResponseSchema))
        .note,
    getAccounts: async () =>
      (await read('register?kind=accounts', AccountsResponseSchema)).data,
    getAccountProperties: async (account: string) =>
      (
        await read(
          `register?kind=account-properties&account=${encodeURIComponent(account)}`,
          AccountPropertiesResponseSchema,
        )
      ).data,
    getPayees: async () =>
      (await read('register?kind=payees', PayeesResponseSchema)).data,
    getCommonPayees: async () =>
      (await read('register?kind=common-payees', CommonPayeesResponseSchema))
        .data,
    getOrphanedPayees: async () =>
      (
        await read(
          'register?kind=orphaned-payees',
          OrphanedPayeesResponseSchema,
        )
      ).data,
    getTags: async () => (await read('tags', TagsResponseSchema)).result,
    getCategoryAutomation: async (id: string) =>
      (
        await read(
          `automations?${new URLSearchParams({ id })}`,
          CategoryAutomationResponseSchema,
        )
      ).data,
    getReportBalances: async (unit: 'earliest' | 'latest') =>
      (await read(`report-balances?unit=${unit}`, ReportBalanceResponseSchema))
        .data,
    getReports: async () =>
      (await read('/api/budget/reports', DataResponseSchema)).data,
    getDashboard: async (table: 'dashboard' | 'dashboard_pages') =>
      (await read(`/api/budget/dashboard?table=${table}`, DataResponseSchema))
        .data,
    getSchedules: async () =>
      (await read('/api/budget/schedules', SchedulesResponseSchema)).data,
    getScheduleDates: async (args: unknown) =>
      (await read('schedules', ScheduleDatesResponseSchema, postJson(args)))
        .result,
    saveSchedule: (args: unknown) =>
      read(
        '/api/budget/schedules',
        SaveScheduleResponseSchema,
        patchJson(args),
      ),
    getTransactionFilters: async () =>
      (await read('/api/budget/filters', DataResponseSchema)).data,
    getMetadata: async (operation: string) =>
      (
        await read(
          `metadata?operation=${encodeURIComponent(operation)}`,
          MetadataResponseSchema,
        )
      ).data.map(row => ({ ...row })),
    getServerInfo: () => read('/api/info', ServerInfoSchema),
    checkTemplates: () =>
      read(
        'templates',
        TemplateNotificationSchema,
        postJson({ action: 'check' }),
      ),
    dryRunTemplate: (args: {
      month: string;
      categoryId: string;
      templates: unknown[];
    }) =>
      read(
        'templates',
        DryRunResponseSchema,
        postJson({ action: 'dry-run', ...args }),
      ),
  };
}

export type HostedApiClient = ReturnType<typeof createHostedApiClient>;
