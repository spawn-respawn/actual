import { Schema } from 'effect';

export const AccountSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  offbudget: Schema.Number,
  closed: Schema.Number,
  sort_order: Schema.NullOr(Schema.Number),
  last_reconciled: Schema.NullOr(Schema.String),
});
export const AccountsResponseSchema = Schema.Struct({
  data: Schema.Array(AccountSchema),
});
export type Account = typeof AccountSchema.Type;

export const AccountPropertiesSchema = Schema.Struct({
  balance: Schema.Number,
  numTransactions: Schema.Number,
});
export const AccountPropertiesResponseSchema = Schema.Struct({
  data: AccountPropertiesSchema,
});
export type AccountProperties = typeof AccountPropertiesSchema.Type;

const payeeFields = {
  id: Schema.String,
  name: Schema.String,
  transfer_acct: Schema.NullOr(Schema.String),
  favorite: Schema.Union(Schema.Boolean, Schema.Number),
  learn_categories: Schema.Union(Schema.Boolean, Schema.Number),
  category: Schema.NullOr(Schema.String),
};
export const PayeeSchema = Schema.Struct(payeeFields);
export const CommonPayeeSchema = Schema.Struct({
  ...payeeFields,
  common: Schema.Union(Schema.Boolean, Schema.Number),
});
export const PayeesResponseSchema = Schema.Struct({
  data: Schema.Array(PayeeSchema),
});
export const CommonPayeesResponseSchema = Schema.Struct({
  data: Schema.Array(CommonPayeeSchema),
});
export const OrphanedPayeesResponseSchema = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String })),
});
export type Payee = typeof PayeeSchema.Type;

export const CategorySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  income: Schema.Number,
  hidden: Schema.Number,
  groupId: Schema.String,
  sort_order: Schema.NullOr(Schema.Number),
  cleanup_def: Schema.NullOr(Schema.String),
  goal_def: Schema.NullOr(Schema.String),
  template_settings: Schema.NullOr(Schema.String),
});
export const CategoryGroupSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  income: Schema.Number,
  hidden: Schema.Number,
  sort_order: Schema.NullOr(Schema.Number),
  categories: Schema.Array(CategorySchema),
});
export const CategoriesResponseSchema = Schema.Struct({
  groups: Schema.Array(CategoryGroupSchema),
});
export const MustTransferResponseSchema = Schema.Struct({
  data: Schema.Boolean,
});
export type Category = typeof CategorySchema.Type;
export type CategoryGroup = typeof CategoryGroupSchema.Type;

const PreferenceValue = Schema.Union(
  Schema.String,
  Schema.Number,
  Schema.Boolean,
  Schema.Null,
);
export const PreferencesResponseSchema = Schema.Record({
  key: Schema.String,
  value: PreferenceValue,
});
export type Preferences = typeof PreferencesResponseSchema.Type;

export const NoteSchema = Schema.Struct({
  id: Schema.String,
  note: Schema.NullOr(Schema.String),
});
export const NoteResponseSchema = Schema.Struct({
  note: Schema.NullOr(NoteSchema),
});
export type Note = typeof NoteSchema.Type;

export const TagSchema = Schema.Struct({
  id: Schema.String,
  tag: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  hidden: Schema.Boolean,
  tombstone: Schema.optional(Schema.Union(Schema.Boolean, Schema.Number)),
});
export const TagsResponseSchema = Schema.Struct({
  result: Schema.Array(TagSchema),
});
export type Tag = typeof TagSchema.Type;

export const CategoryAutomationSchema = Schema.Struct({
  id: Schema.String,
  templates: Schema.Array(Schema.Unknown),
  cleanup: Schema.Array(Schema.Unknown),
  imported: Schema.Boolean,
});
export const CategoryAutomationResponseSchema = Schema.Struct({
  data: CategoryAutomationSchema,
});
export type CategoryAutomation = typeof CategoryAutomationSchema.Type;

export const ReportBalanceResponseSchema = Schema.Struct({
  data: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      date: Schema.String,
    }),
  ),
});

export const ScheduleRowSchema = Schema.Struct({
  id: Schema.String,
  schedule: Schema.String,
  rule: Schema.String,
  next_date: Schema.NullOr(Schema.Number),
  has_transaction: Schema.Number,
});
export const SchedulesResponseSchema = Schema.Struct({
  data: Schema.Array(ScheduleRowSchema),
});
export const ScheduleDatesResponseSchema = Schema.Struct({
  result: Schema.Array(Schema.String),
});
export const SaveScheduleResponseSchema = Schema.Struct({
  id: Schema.String,
});
export type ScheduleRow = typeof ScheduleRowSchema.Type;

export const DataResponseSchema = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
});
export const MetadataResponseSchema = Schema.Struct({
  data: Schema.Array(
    Schema.Record({ key: Schema.String, value: Schema.Unknown }),
  ),
});
export const ServerInfoSchema = Schema.Struct({
  build: Schema.optional(
    Schema.Struct({
      version: Schema.optional(Schema.Unknown),
    }),
  ),
});

export const TemplateNotificationSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal('message', 'warning', 'error')),
  sticky: Schema.optional(Schema.Boolean),
  message: Schema.String,
  pre: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Number),
  sourceCount: Schema.optional(Schema.Number),
  sinkCount: Schema.optional(Schema.Number),
});
export const DryRunResponseSchema = Schema.Struct({
  budgeted: Schema.Number,
  perTemplate: Schema.Array(Schema.Number),
});
export type TemplateNotification = typeof TemplateNotificationSchema.Type;
export type DryRunResult = typeof DryRunResponseSchema.Type;
