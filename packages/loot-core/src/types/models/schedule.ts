import type { RecurConfig } from '#types/schedule-recurrence';

import type { AccountEntity } from './account';
import type { PayeeEntity } from './payee';
import type { RuleActionEntity, RuleConditionEntity, RuleEntity } from './rule';

export type { RecurConfig, RecurPattern } from '#types/schedule-recurrence';

export type ScheduleEntity = {
  id: string;
  name?: string;
  rule: RuleEntity['id'];
  next_date: string;
  completed: boolean;
  posts_transaction: boolean;
  custom_upcoming_length?: string | null;
  tombstone: boolean;
  sort_order?: number;

  // These are special fields that are actually pulled from the
  // underlying rule
  _payee: PayeeEntity['id'];
  _account: AccountEntity['id'];
  _amount: number | { num1: number; num2: number };
  _amountOp: string;
  _date: RecurConfig | string;
  _conditions: RuleConditionEntity[];
  _actions: RuleActionEntity[];
  _has_splits?: boolean;
};

export type DiscoverScheduleEntity = {
  id: ScheduleEntity['id'];
  account: AccountEntity['id'];
  payee: PayeeEntity['id'];
  date: RecurConfig;
  amount: ScheduleEntity['_amount'];
  _conditions: ScheduleEntity['_conditions'];
};
