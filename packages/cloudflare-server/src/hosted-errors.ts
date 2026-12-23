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
