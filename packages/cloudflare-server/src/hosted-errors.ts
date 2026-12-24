import { Data } from 'effect';

export class InvalidHostedRequest extends Data.TaggedError(
  'InvalidHostedRequest',
)<{
  readonly message: string;
}> {}

export class RevisionConflict extends Data.TaggedError('RevisionConflict')<{
  readonly message: string;
}> {}

export class HostedPayloadTooLarge extends Data.TaggedError(
  'HostedPayloadTooLarge',
)<{
  readonly message: string;
}> {}

export type BudgetMutationErrorKind = 'invalid' | 'conflict';

export class BudgetMutationError extends Data.TaggedError(
  'BudgetMutationError',
)<{
  readonly kind: BudgetMutationErrorKind;
  readonly message: string;
}> {}

export function mutationErrorStatus(error: BudgetMutationError): number {
  return error.kind === 'conflict' ? 409 : 400;
}
