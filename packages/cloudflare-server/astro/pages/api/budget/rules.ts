import type { RuleActionEntity } from '@actual-app/core/types/models/rule';
import type { APIRoute } from 'astro';

import { bindings } from '#astro/bindings';
import { authorizeOwner, ownerConfigured } from '#astro/owner-session';
import {
  addPayeeRenameRule,
  addRule,
  applyRuleActions,
  deleteRule,
  deleteRules,
  getPayeeRuleCounts,
  getPayeeRules,
  getRule,
  listRules,
  runRules,
  updateRule,
  validateRule,
} from '#server/budget/rule-management';

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const POST: APIRoute = async context => {
  const { DB, SINGLE_USER_TOKEN } = bindings;
  if (!DB || !SINGLE_USER_TOKEN || !ownerConfigured(bindings)) {
    return json({ error: 'server is not configured' }, 503);
  }
  const status = await authorizeOwner(context, SINGLE_USER_TOKEN);
  if (status !== 200) return json({ error: 'unauthorized' }, status);
  const input = object(await context.request.json().catch(() => null));
  if (!input || typeof input.action !== 'string') {
    return json({ error: 'Invalid rule request' }, 400);
  }
  switch (input.action) {
    case 'list':
      return json(await listRules(DB));
    case 'get': {
      if (typeof input.id !== 'string') return json(null);
      return json(await getRule(DB, input.id));
    }
    case 'add':
      return json(await addRule(DB, input.rule));
    case 'update':
      return json(await updateRule(DB, input.rule));
    case 'delete':
      if (typeof input.id !== 'string') return json(false);
      return json(await deleteRule(DB, input.id));
    case 'delete-all':
      if (
        !Array.isArray(input.ids) ||
        !input.ids.every(id => typeof id === 'string')
      ) {
        return json({ error: 'Invalid rule ids' }, 400);
      }
      return json(await deleteRules(DB, input.ids));
    case 'payee-rules':
      if (typeof input.id !== 'string') return json([]);
      return json(await getPayeeRules(DB, input.id));
    case 'payee-rule-counts':
      return json(await getPayeeRuleCounts(DB));
    case 'payee-rename':
      if (
        !Array.isArray(input.fromNames) ||
        !input.fromNames.every(name => typeof name === 'string') ||
        typeof input.to !== 'string'
      ) {
        return json({ error: 'Invalid payee rename' }, 400);
      }
      return json(await addPayeeRenameRule(DB, input.fromNames, input.to));
    case 'validate':
      return json(validateRule(input.rule));
    case 'run':
      if (!object(input.transaction)) {
        return json({ error: 'Invalid transaction' }, 400);
      }
      return json(
        await runRules(DB, input.transaction as Record<string, unknown>),
      );
    case 'apply-actions': {
      if (
        !Array.isArray(input.transactions) ||
        !input.transactions.every(transaction => object(transaction)) ||
        !Array.isArray(input.actions)
      ) {
        return json({ error: 'Invalid rule actions' }, 400);
      }
      return json(
        await applyRuleActions(
          DB,
          input.transactions as Array<Record<string, unknown>>,
          input.actions as RuleActionEntity[],
        ),
      );
    }
    default:
      return json({ error: 'Unknown rule action' }, 400);
  }
};
