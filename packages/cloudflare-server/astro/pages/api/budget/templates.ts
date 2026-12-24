import type { APIRoute } from 'astro';
import { Either, Schema } from 'effect';

import { json, ownerRoute } from '#astro/owner-route';
import {
  AutomationId,
  FundingTemplates,
} from '#server/budget/budget-automation-schema';
import {
  applyFundingTemplates,
  checkBudgetTemplates,
  dryRunCategoryTemplate,
  runCleanupRules,
} from '#server/budget/budget-templates';

const Month = Schema.String.pipe(Schema.pattern(/^\d{4}-(0[1-9]|1[0-2])$/));
const Request = Schema.Union(
  Schema.Struct({
    action: Schema.Literal('apply'),
    month: Month,
    force: Schema.Boolean,
    categoryIds: Schema.optional(
      Schema.Array(AutomationId).pipe(
        Schema.minItems(1),
        Schema.maxItems(1000),
      ),
    ),
  }),
  Schema.Struct({ action: Schema.Literal('cleanup'), month: Month }),
  Schema.Struct({ action: Schema.Literal('check') }),
  Schema.Struct({
    action: Schema.Literal('dry-run'),
    month: Month,
    categoryId: AutomationId,
    templates: FundingTemplates,
  }),
);
const decode = Schema.decodeUnknownEither(Request, {
  onExcessProperty: 'error',
});

export const POST: APIRoute = ownerRoute(async (context, DB) => {
  const request = decode(await context.request.json().catch(() => null));
  if (Either.isLeft(request)) {
    return json({ error: 'Invalid template request' }, 400);
  }
  const input = request.right;
  switch (input.action) {
    case 'apply': {
      const result = await applyFundingTemplates(DB, {
        month: input.month,
        force: input.force,
        categoryIds: input.categoryIds,
      });
      return result === 'conflict'
        ? json({ error: 'conflict' }, 409)
        : json(result);
    }
    case 'cleanup': {
      const result = await runCleanupRules(DB, { month: input.month });
      return result === 'conflict'
        ? json({ error: 'conflict' }, 409)
        : json(result);
    }
    case 'check':
      return json(await checkBudgetTemplates(DB));
    case 'dry-run':
      return json(
        await dryRunCategoryTemplate(DB, {
          month: input.month,
          categoryId: input.categoryId,
          templates: [...input.templates],
        }),
      );
    default: {
      const exhaustive: never = input;
      throw new Error(`Unsupported template action: ${String(exhaustive)}`);
    }
  }
});
