import type {
  RuleActionEntity,
  RuleConditionEntity,
  RuleEntity,
} from '@actual-app/core/types/models/rule';

import { executeSetRuleAction } from '#server/budget/formula';

type StoredRule = Record<string, unknown>;

const internalToPublic: Record<string, string> = {
  description: 'payee',
  acct: 'account',
  financial_id: 'imported_id',
  imported_description: 'imported_payee',
  transferred_id: 'transfer_id',
  isParent: 'is_parent',
  isChild: 'is_child',
};
const publicToInternal = Object.fromEntries(
  Object.entries(internalToPublic).map(([internal, publicName]) => [
    publicName,
    internal,
  ]),
);

const conditionFields = new Set([
  'account',
  'amount',
  'category',
  'category_group',
  'date',
  'notes',
  'payee',
  'payee_name',
  'imported_payee',
  'saved',
  'transfer',
  'parent',
  'cleared',
  'reconciled',
]);
const conditionOps = new Set([
  'is',
  'isNot',
  'contains',
  'doesNotContain',
  'matches',
  'oneOf',
  'notOneOf',
  'gt',
  'gte',
  'lt',
  'lte',
  'isapprox',
  'isbetween',
  'hasTags',
  'hasAnyTag',
  'onBudget',
  'offBudget',
  'and',
  'or',
  'true',
  'false',
]);
const actionOps = new Set([
  'set',
  'set-split-amount',
  'link-schedule',
  'prepend-notes',
  'append-notes',
  'delete-transaction',
]);
const actionFields = new Set([
  'account',
  'amount',
  'category',
  'category_group',
  'date',
  'notes',
  'payee',
  'payee_name',
  'imported_payee',
  'cleared',
  'reconciled',
  'transfer',
  'parent',
  'schedule',
]);

type ValidationError = {
  conditionErrors: string[];
  actionErrors: string[];
};

function parseJson(value: unknown, fallback: unknown) {
  if (typeof value !== 'string') return value ?? fallback;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return fallback;
  }
}

function mapFieldOut(value: unknown) {
  return typeof value === 'string' ? (internalToPublic[value] ?? value) : value;
}

function mapFieldIn(value: unknown) {
  return typeof value === 'string' ? (publicToInternal[value] ?? value) : value;
}

function normalizeRule(rowKey: string, rowJson: string): RuleEntity | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rowJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const row = parsed as StoredRule;
  if (row.tombstone === true || Number(row.tombstone) === 1) return null;
  const rawConditions = parseJson(row.conditions, []);
  const rawActions = parseJson(row.actions, []);
  if (!Array.isArray(rawConditions) || !Array.isArray(rawActions)) return null;
  const stageValue = row.stage;
  const stage =
    stageValue === 'pre' || stageValue === 'post' || stageValue === null
      ? stageValue
      : stageValue === 'cleanup' || stageValue === 'modify'
        ? 'pre'
        : null;
  const conditionsOp =
    row.conditionsOp === 'or' || row.conditions_op === 'or' ? 'or' : 'and';
  return {
    id: typeof row.id === 'string' && row.id ? row.id : rowKey,
    stage,
    conditionsOp,
    conditions: rawConditions.map(condition => ({
      ...(condition as Record<string, unknown>),
      field: mapFieldOut((condition as Record<string, unknown>).field),
    })) as RuleConditionEntity[],
    actions: rawActions.map(action => ({
      ...(action as Record<string, unknown>),
      field: mapFieldOut((action as Record<string, unknown>).field),
    })) as RuleActionEntity[],
  };
}

function serializeRule(rule: RuleEntity) {
  return JSON.stringify({
    id: rule.id,
    stage: rule.stage,
    conditions_op: rule.conditionsOp,
    conditions: JSON.stringify(
      rule.conditions.map(condition => ({
        ...condition,
        field: mapFieldIn(condition.field),
      })),
    ),
    actions: JSON.stringify(
      rule.actions.map(action => ({
        ...action,
        ...('field' in action
          ? { field: mapFieldIn((action as { field?: unknown }).field) }
          : {}),
      })),
    ),
    tombstone: 0,
  });
}

export function validateRule(
  input: unknown,
): { rule: RuleEntity } | { error: ValidationError } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      error: {
        conditionErrors: ['Invalid rule'],
        actionErrors: [],
      },
    };
  }
  const value = input as Record<string, unknown>;
  const conditionErrors: string[] = [];
  const actionErrors: string[] = [];
  if (
    !Array.isArray(value.conditions) ||
    !value.conditions.every(
      condition =>
        condition &&
        typeof condition === 'object' &&
        !Array.isArray(condition) &&
        typeof (condition as Record<string, unknown>).field === 'string' &&
        conditionFields.has(
          (condition as Record<string, unknown>).field as string,
        ) &&
        typeof (condition as Record<string, unknown>).op === 'string' &&
        conditionOps.has((condition as Record<string, unknown>).op as string),
    )
  ) {
    conditionErrors.push('Invalid condition');
  }
  if (
    !Array.isArray(value.actions) ||
    !value.actions.every(action => {
      if (
        !action ||
        typeof action !== 'object' ||
        Array.isArray(action) ||
        typeof (action as Record<string, unknown>).op !== 'string' ||
        !actionOps.has((action as Record<string, unknown>).op as string)
      ) {
        return false;
      }
      const op = (action as Record<string, unknown>).op as string;
      if (op !== 'set') return true;
      const field = (action as Record<string, unknown>).field;
      return typeof field === 'string' && actionFields.has(field);
    })
  ) {
    actionErrors.push('Invalid action');
  }
  const stage = value.stage;
  if (
    stage !== 'pre' &&
    stage !== 'post' &&
    stage !== null &&
    stage !== undefined
  ) {
    conditionErrors.push('Invalid stage');
  }
  const conditionsOp = value.conditionsOp;
  if (conditionsOp !== 'and' && conditionsOp !== 'or') {
    conditionErrors.push('Invalid conditionsOp');
  }
  if (conditionErrors.length || actionErrors.length) {
    return { error: { conditionErrors, actionErrors } };
  }
  return {
    rule: {
      id: typeof value.id === 'string' ? value.id : '',
      stage: (stage ?? null) as 'pre' | 'post' | null,
      conditionsOp: conditionsOp as 'and' | 'or',
      conditions: value.conditions as RuleConditionEntity[],
      actions: value.actions as RuleActionEntity[],
    },
  };
}

function conditionScore(rule: RuleEntity) {
  const scores: Record<string, number> = {
    is: 10,
    isNot: 10,
    oneOf: 9,
    notOneOf: 9,
    isapprox: 5,
    isbetween: 5,
    gt: 1,
    gte: 1,
    lt: 1,
    lte: 1,
    contains: 0,
    doesNotContain: 0,
    matches: 0,
    hasTags: 0,
    hasAnyTag: 0,
    onBudget: 0,
    offBudget: 0,
  };
  const initial = rule.conditions.reduce(
    (score, condition) => score + (scores[condition.op] ?? 0),
    0,
  );
  const exact = rule.conditions.every(condition =>
    ['is', 'isNot', 'isapprox', 'oneOf', 'notOneOf'].includes(condition.op),
  );
  return exact ? initial * 2 : initial;
}

function rankRules(rules: RuleEntity[]) {
  const groups = {
    pre: [] as RuleEntity[],
    normal: [] as RuleEntity[],
    post: [] as RuleEntity[],
  };
  for (const rule of rules) {
    if (rule.stage === 'pre') groups.pre.push(rule);
    else if (rule.stage === 'post') groups.post.push(rule);
    else groups.normal.push(rule);
  }
  const sort = (items: RuleEntity[]) =>
    [...items].sort((a, b) => {
      const difference = conditionScore(a) - conditionScore(b);
      if (difference !== 0) return difference;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  return [...sort(groups.pre), ...sort(groups.normal), ...sort(groups.post)];
}

async function allStoredRules(db: D1Database) {
  const { results } = await db
    .prepare(
      "SELECT record_key AS id, row_json FROM budget_records WHERE table_name = 'rules' ORDER BY record_key",
    )
    .all<{ id: string; row_json: string }>();
  const rules: RuleEntity[] = [];
  for (const row of results) {
    const rule = normalizeRule(row.id, row.row_json);
    if (rule) rules.push(rule);
  }
  return rankRules(rules);
}

async function storedRule(db: D1Database, id: string) {
  const row = await db
    .prepare(
      "SELECT row_json FROM budget_records WHERE table_name = 'rules' AND record_key = ?",
    )
    .bind(id)
    .first<{ row_json: string }>();
  return row ? normalizeRule(id, row.row_json) : null;
}

function revisionStatement(db: D1Database) {
  return db.prepare(
    "UPDATE budget_revisions SET revision = revision + 1 WHERE id = 'hosted-budget' AND changes() > 0",
  );
}

async function ruleExistsInSchedules(db: D1Database, id: string) {
  return db
    .prepare(
      `SELECT 1 AS found FROM budget_records
       WHERE table_name = 'schedules'
         AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0
         AND json_extract(row_json, '$.rule') = ?`,
    )
    .bind(id)
    .first<{ found: number }>();
}

export async function listRules(db: D1Database) {
  return allStoredRules(db);
}

export async function getRule(db: D1Database, id: string) {
  return storedRule(db, id);
}

export async function addRule(db: D1Database, input: unknown) {
  const checked = validateRule(input);
  if ('error' in checked) return checked;
  const id = crypto.randomUUID();
  const rule = { ...checked.rule, id };
  await db.batch([
    db
      .prepare(
        "INSERT INTO budget_records (table_name, record_key, row_json) VALUES ('rules', ?, ?)",
      )
      .bind(id, serializeRule(rule)),
    revisionStatement(db),
  ]);
  return rule;
}

export async function updateRule(db: D1Database, input: unknown) {
  const checked = validateRule(input);
  if ('error' in checked) return checked;
  if (!checked.rule.id) {
    return {
      error: {
        conditionErrors: ['Missing rule id'],
        actionErrors: [],
      },
    };
  }
  const existing = await storedRule(db, checked.rule.id);
  if (!existing) {
    return {
      error: {
        conditionErrors: ['Rule not found'],
        actionErrors: [],
      },
    };
  }
  await db.batch([
    db
      .prepare(
        `INSERT INTO budget_records (table_name, record_key, row_json) VALUES ('rules', ?, ?)
         ON CONFLICT (table_name, record_key) DO UPDATE SET row_json = excluded.row_json`,
      )
      .bind(checked.rule.id, serializeRule(checked.rule)),
    revisionStatement(db),
  ]);
  return checked.rule;
}

export async function deleteRule(db: D1Database, id: string) {
  if (await ruleExistsInSchedules(db, id)) return false;
  const [result] = await db.batch([
    db
      .prepare(
        `UPDATE budget_records SET row_json = json_set(row_json, '$.tombstone', 1)
         WHERE table_name = 'rules' AND record_key = ? AND coalesce(json_extract(row_json, '$.tombstone'), 0) = 0`,
      )
      .bind(id),
    revisionStatement(db),
  ]);
  return result.meta.changes > 0;
}

export async function deleteRules(db: D1Database, ids: string[]) {
  let someDeletionsFailed = false;
  for (const id of ids) {
    if (!(await deleteRule(db, id))) someDeletionsFailed = true;
  }
  return { someDeletionsFailed };
}

export async function getPayeeRules(db: D1Database, payeeId: string) {
  const rules = await allStoredRules(db);
  return rules.filter(rule =>
    rule.conditions.some(
      condition =>
        condition.field === 'payee' &&
        (condition.op === 'is'
          ? condition.value === payeeId
          : condition.op === 'oneOf' &&
            Array.isArray(condition.value) &&
            condition.value.includes(payeeId)),
    ),
  );
}

export async function getPayeeRuleCounts(db: D1Database) {
  const rules = await allStoredRules(db);
  const counts: Record<string, number> = {};
  for (const rule of rules) {
    for (const condition of rule.conditions) {
      if (condition.field !== 'payee') continue;
      if (condition.op === 'is' && typeof condition.value === 'string') {
        counts[condition.value] = (counts[condition.value] ?? 0) + 1;
      } else if (
        (condition.op === 'oneOf' || condition.op === 'notOneOf') &&
        Array.isArray(condition.value)
      ) {
        for (const id of condition.value) {
          if (typeof id === 'string') {
            counts[id] = (counts[id] ?? 0) + 1;
          }
        }
      }
    }
  }
  return counts;
}

export async function addPayeeRenameRule(
  db: D1Database,
  fromNames: string[],
  to: string,
) {
  const rules = await allStoredRules(db);
  const existing = rules.find(
    rule =>
      rule.stage === 'pre' &&
      rule.conditions.length === 1 &&
      rule.conditions[0].op === 'oneOf' &&
      rule.conditions[0].field === 'imported_payee' &&
      rule.actions.length === 1 &&
      rule.actions[0].op === 'set' &&
      rule.actions[0].field === 'payee' &&
      rule.actions[0].value === to,
  );
  if (existing) {
    const oldValues = Array.isArray(existing.conditions[0].value)
      ? (existing.conditions[0].value as unknown[]).filter(
          (value): value is string => typeof value === 'string',
        )
      : [];
    const value = [...new Set([...oldValues, ...fromNames.filter(Boolean)])];
    await updateRule(db, {
      ...existing,
      conditions: [{ ...existing.conditions[0], value }],
    });
    return existing.id;
  }
  const added = await addRule(db, {
    stage: 'pre',
    conditionsOp: 'and',
    conditions: [
      {
        op: 'oneOf',
        field: 'imported_payee',
        value: fromNames.filter(Boolean),
      },
    ],
    actions: [{ op: 'set', field: 'payee', value: to }],
  });
  if ('error' in added) throw new Error('Could not create payee rename rule');
  return added.id;
}

function dateOnly(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 10) return null;
  return value.slice(0, 10);
}

function matchCondition(
  condition: RuleConditionEntity,
  transaction: Record<string, unknown>,
  context?: {
    accounts?: Map<string, { offbudget: number }>;
    categories?: Map<string, { group: string | null }>;
  },
): boolean {
  const field: string =
    condition.field === 'category_group'
      ? 'category_group'
      : (condition.field as string);
  let actual = transaction[field];
  if (field === 'payee_name' && !actual) actual = transaction.payee_name ?? '';
  if (field === 'parent') actual = Boolean(transaction.is_parent);
  if (field === 'transfer') actual = Boolean(transaction.transfer_id);
  if (field === 'category_group' && typeof transaction.category === 'string') {
    actual = context?.categories?.get(transaction.category)?.group ?? null;
  }
  if (
    field === 'account' &&
    typeof transaction.account === 'string' &&
    context
  ) {
    actual = transaction.account;
  }
  const op = condition.op;
  const value = condition.value;
  if (op === 'onBudget') {
    if (typeof actual !== 'string') return false;
    return context?.accounts?.get(actual)?.offbudget === 0;
  }
  if (op === 'offBudget') {
    if (typeof actual !== 'string') return false;
    return context?.accounts?.get(actual)?.offbudget === 1;
  }
  if (op === 'is' || op === 'isNot') {
    const matches = compareValue(
      actual,
      value,
      condition.type,
      condition.options,
    );
    return op === 'is' ? matches : !matches;
  }
  if (op === 'oneOf' || op === 'notOneOf') {
    if (!Array.isArray(value)) return false;
    const matches = value.some(entry =>
      compareValue(actual, entry, condition.type, condition.options),
    );
    return op === 'oneOf' ? matches : !matches;
  }
  if (op === 'contains' || op === 'doesNotContain') {
    const text = typeof actual === 'string' ? actual.toLowerCase() : '';
    const needle = typeof value === 'string' ? value.toLowerCase() : '';
    const matches = text.includes(needle);
    return op === 'contains' ? matches : !matches;
  }
  if (op === 'matches') {
    if (typeof actual !== 'string' || typeof value !== 'string') return false;
    try {
      return new RegExp(value, 'i').test(actual);
    } catch {
      return false;
    }
  }
  if (op === 'hasTags' || op === 'hasAnyTag') {
    if (typeof actual !== 'string' || typeof value !== 'string') return false;
    const tags = value
      .split(/\s+/)
      .map(tag => tag.replace(/^#/, ''))
      .filter(Boolean);
    const note = actual.toLowerCase();
    const results = tags.map(tag =>
      new RegExp(
        `(?<!#)${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|#|$)`,
        'i',
      ).test(note),
    );
    return op === 'hasTags' ? results.every(Boolean) : results.some(Boolean);
  }
  if (op === 'isbetween') {
    if (
      typeof actual !== 'number' ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      return false;
    }
    const low = Number((value as Record<string, unknown>).num1);
    const high = Number((value as Record<string, unknown>).num2);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return false;
    return actual >= Math.min(low, high) && actual <= Math.max(low, high);
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (typeof actual !== 'number') return false;
    let target: unknown = value;
    if (
      target &&
      typeof target === 'object' &&
      !Array.isArray(target) &&
      'value' in target
    ) {
      target = (target as { value: unknown }).value;
    }
    if (typeof target !== 'number') return false;
    if (op === 'gt') return actual > target;
    if (op === 'gte') return actual >= target;
    if (op === 'lt') return actual < target;
    return actual <= target;
  }
  if (op === 'isapprox') {
    if (condition.type === 'date' || field === 'date') {
      const actualDate = dateOnly(actual);
      const expected = dateOnly(value);
      if (!actualDate || !expected) return false;
      const diff =
        (new Date(`${actualDate}T00:00:00Z`).getTime() -
          new Date(`${expected}T00:00:00Z`).getTime()) /
        86_400_000;
      return Math.abs(diff) <= 2;
    }
    if (typeof actual === 'number' && typeof value === 'number') {
      return Math.abs(actual - value) <= Math.round(Math.abs(value) * 0.075);
    }
    return compareValue(actual, value, condition.type, condition.options);
  }
  if (op === 'and' && Array.isArray(value)) {
    return value.every(entry =>
      entry && typeof entry === 'object'
        ? matchCondition(entry as RuleConditionEntity, transaction, context)
        : false,
    );
  }
  return false;
}

function compareValue(
  actual: unknown,
  expected: unknown,
  type?: string,
  options?: { inflow?: boolean; outflow?: boolean },
) {
  if (
    type === 'number' &&
    typeof actual === 'number' &&
    typeof expected === 'number'
  ) {
    if (options?.outflow && actual > 0) return false;
    if (options?.inflow && actual < 0) return false;
    return actual === expected;
  }
  if (type === 'string') {
    const left = actual == null ? '' : String(actual).toLowerCase();
    const right = expected == null ? '' : String(expected).toLowerCase();
    return left === right;
  }
  if (type === 'boolean') return Boolean(actual) === Boolean(expected);
  if (Array.isArray(expected)) return expected.includes(actual);
  return actual === expected;
}

function applyAction(
  action: RuleActionEntity,
  transaction: Record<string, unknown>,
): string[] {
  switch (action.op) {
    case 'set': {
      const field = action.field;
      if (!field) return [];
      if (action.options?.formula || action.options?.template) {
        return executeSetRuleAction(action, transaction);
      }
      if (field === 'payee_name') {
        transaction.payee_name = action.value;
        transaction.payee = 'new';
      } else {
        transaction[field] = action.value;
      }
      return [];
    }
    case 'prepend-notes':
      transaction.notes = transaction.notes
        ? `${String(action.value)}${String(transaction.notes)}`
        : action.value;
      return [];
    case 'append-notes':
      transaction.notes = transaction.notes
        ? `${String(transaction.notes)}${String(action.value)}`
        : action.value;
      return [];
    case 'delete-transaction':
      transaction.tombstone = 1;
      return [];
    case 'link-schedule':
      transaction.schedule = action.value;
      return [];
    default:
      return [];
  }
}

function matchesRule(
  rule: RuleEntity,
  transaction: Record<string, unknown>,
  context?: Parameters<typeof matchCondition>[2],
) {
  if (rule.conditions.length === 0) return false;
  return rule.conditionsOp === 'or'
    ? rule.conditions.some(condition =>
        matchCondition(condition, transaction, context),
      )
    : rule.conditions.every(condition =>
        matchCondition(condition, transaction, context),
      );
}

async function ruleContext(db: D1Database) {
  const [accounts, categories] = await db.batch([
    db.prepare('SELECT id, offbudget FROM budget_accounts WHERE tombstone = 0'),
    db.prepare(
      'SELECT id, category_group_id AS "group" FROM budget_categories WHERE tombstone = 0',
    ),
  ]);
  return {
    accounts: new Map(
      (accounts.results as Array<{ id: string; offbudget: number }>).map(
        row => [row.id, row],
      ),
    ),
    categories: new Map(
      (categories.results as Array<{ id: string; group: string | null }>).map(
        row => [row.id, row],
      ),
    ),
  };
}

async function runRulesWithData(
  db: D1Database,
  transaction: Record<string, unknown>,
  rules: RuleEntity[],
  context: Awaited<ReturnType<typeof ruleContext>>,
) {
  const result = { ...transaction };
  for (const rule of rules) {
    if (matchesRule(rule, result, context)) {
      for (const action of rule.actions) applyAction(action, result);
    }
  }
  if (result.payee === 'new' && typeof result.payee_name === 'string') {
    const existing = await db
      .prepare(
        'SELECT id FROM budget_payees WHERE name = ? AND tombstone = 0 LIMIT 1',
      )
      .bind(result.payee_name)
      .first<{ id: string }>();
    if (existing) {
      result.payee = existing.id;
    } else {
      const id = crypto.randomUUID();
      await db
        .prepare(
          'INSERT INTO budget_payees (id, name, tombstone) VALUES (?, ?, 0)',
        )
        .bind(id, result.payee_name)
        .run();
      result.payee = id;
    }
    delete result.payee_name;
  }
  return result;
}

export async function runRules(
  db: D1Database,
  transaction: Record<string, unknown>,
) {
  const rules = await allStoredRules(db);
  if (rules.length === 0) return { ...transaction };
  const context = await ruleContext(db);
  return runRulesWithData(db, transaction, rules, context);
}

export async function applyRuleActions(
  db: D1Database,
  transactions: Array<Record<string, unknown>>,
  actions: RuleActionEntity[],
) {
  const errors: string[] = [];
  const updated: Array<Record<string, unknown>> = [];
  const statements: D1PreparedStatement[] = [];
  for (const transaction of transactions) {
    if (typeof transaction.id !== 'string') continue;
    const changes = { ...transaction };
    for (const action of actions) {
      errors.push(...applyAction(action, changes));
    }
    const categoryChanged =
      JSON.stringify(changes.category) !== JSON.stringify(transaction.category);
    const payeeChanged =
      JSON.stringify(changes.payee) !== JSON.stringify(transaction.payee);
    const notesChanged =
      JSON.stringify(changes.notes) !== JSON.stringify(transaction.notes);
    const amountChanged =
      JSON.stringify(changes.amount) !== JSON.stringify(transaction.amount);
    const clearedChanged =
      JSON.stringify(changes.cleared) !== JSON.stringify(transaction.cleared);
    const reconciledChanged =
      JSON.stringify(changes.reconciled) !==
      JSON.stringify(transaction.reconciled);
    const tombstoneChanged =
      JSON.stringify(changes.tombstone) !==
      JSON.stringify(transaction.tombstone);
    if (
      categoryChanged ||
      payeeChanged ||
      notesChanged ||
      amountChanged ||
      clearedChanged ||
      reconciledChanged ||
      tombstoneChanged
    ) {
      statements.push(
        db
          .prepare(
            `UPDATE budget_transactions SET
              category_id = CASE WHEN ?1 THEN ?2 ELSE category_id END,
              payee_id = CASE WHEN ?3 THEN ?4 ELSE payee_id END,
              notes = CASE WHEN ?5 THEN ?6 ELSE notes END,
              amount = CASE WHEN ?7 THEN ?8 ELSE amount END,
              cleared = CASE WHEN ?9 THEN ?10 ELSE cleared END,
              reconciled = CASE WHEN ?11 THEN ?12 ELSE reconciled END,
              tombstone = CASE WHEN ?13 THEN 1 ELSE tombstone END
             WHERE id = ?14`,
          )
          .bind(
            categoryChanged ? 1 : 0,
            (changes.category as string | null | undefined) ?? null,
            payeeChanged ? 1 : 0,
            (changes.payee as string | null | undefined) ?? null,
            notesChanged ? 1 : 0,
            (changes.notes as string | null | undefined) ?? null,
            amountChanged ? 1 : 0,
            typeof changes.amount === 'number' ? changes.amount : 0,
            clearedChanged ? 1 : 0,
            changes.cleared === true ? 1 : 0,
            reconciledChanged ? 1 : 0,
            changes.reconciled === true ? 1 : 0,
            tombstoneChanged ? 1 : 0,
            transaction.id,
          ),
      );
      updated.push(changes);
    }
  }
  if (statements.length) {
    await db.batch([...statements, revisionStatement(db)]);
  }
  return { added: [], updated, deleted: [], errors };
}

export async function checkRulesTemplate(db: D1Database) {
  return allStoredRules(db);
}

function transactionForRules(transaction: Record<string, unknown>) {
  return {
    id: transaction.id,
    account: transaction.accountId ?? undefined,
    category: transaction.categoryId ?? undefined,
    payee: transaction.payeeId ?? undefined,
    amount: transaction.amount,
    notes: transaction.notes ?? undefined,
    date:
      typeof transaction.date === 'number'
        ? `${Math.floor(transaction.date / 10000)}-${String(Math.floor(transaction.date / 100) % 100).padStart(2, '0')}-${String(transaction.date % 100).padStart(2, '0')}`
        : undefined,
    cleared: Boolean(transaction.cleared),
    reconciled: Boolean(transaction.reconciled),
    imported_payee: transaction.importedDescription ?? undefined,
    is_parent: Boolean(transaction.isParent),
    transfer_id: transaction.transferredId ?? undefined,
    schedule: transaction.schedule ?? undefined,
  };
}

function applyRuleChanges<T extends Record<string, unknown>>(
  transaction: T,
  publicTransaction: Record<string, unknown>,
  result: Record<string, unknown>,
): T {
  if (transaction.isChild) return transaction;
  const updates: Record<string, unknown> = {};
  if (result.category !== publicTransaction.category) {
    updates.categoryId = result.category ?? null;
  }
  if (result.payee !== publicTransaction.payee) {
    updates.payeeId = result.payee ?? null;
  }
  if (result.account !== publicTransaction.account) {
    updates.accountId = result.account ?? null;
  }
  if (result.amount !== publicTransaction.amount) {
    updates.amount = result.amount;
  }
  if (result.notes !== publicTransaction.notes) {
    updates.notes = result.notes ?? null;
  }
  if (result.cleared !== publicTransaction.cleared) {
    updates.cleared = Boolean(result.cleared);
  }
  if (result.reconciled !== publicTransaction.reconciled) {
    updates.reconciled = Boolean(result.reconciled);
  }
  if (result.tombstone !== publicTransaction.tombstone) {
    updates.tombstone = Boolean(result.tombstone);
  }
  if (result.schedule !== publicTransaction.schedule) {
    updates.schedule = result.schedule ?? null;
  }
  if (
    typeof result.date === 'string' &&
    result.date !== publicTransaction.date
  ) {
    updates.date = Number(result.date.replaceAll('-', ''));
  }
  return { ...transaction, ...updates };
}

export async function applyRulesToAddedTransactions<
  T extends Record<string, unknown>,
>(db: D1Database, transactions: T[]): Promise<T[]> {
  if (transactions.length === 0) return transactions;
  const rules = await allStoredRules(db);
  if (rules.length === 0) return transactions;
  const context = await ruleContext(db);
  const result: T[] = [];
  for (const transaction of transactions) {
    if (transaction.isChild) {
      result.push(transaction);
      continue;
    }
    const publicTransaction = transactionForRules(transaction);
    const ruled = await runRulesWithData(db, publicTransaction, rules, context);
    result.push(applyRuleChanges(transaction, publicTransaction, ruled));
  }
  return result;
}
