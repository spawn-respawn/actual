import { HostedPayloadTooLarge } from '#server/hosted-errors';

// Documented D1 limits. Keep these in one place so API validation matches the
// database failure boundary instead of surfacing opaque D1 errors.
export const D1_MAX_ROW_BYTES = 2 * 1024 * 1024;
export const D1_MAX_SQL_BYTES = 100_000;
export const D1_MAX_BIND_PARAMETERS = 100;
export const HOSTED_BATCH_CHANGE_LIMIT = 90;
export const HOSTED_IMPORT_BATCH_LIMIT = 90;

const textEncoder = new TextEncoder();

export function assertD1RowSize(value: unknown, label: string): void {
  assertValueSize(value, label, new Set());
  let serialized: string;
  try {
    serialized = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'bigint' ? item.toString() : item,
    );
  } catch {
    throw new HostedPayloadTooLarge({
      message: `${label} cannot be serialized for D1`,
    });
  }
  if (textEncoder.encode(serialized).byteLength > D1_MAX_ROW_BYTES) {
    throw new HostedPayloadTooLarge({
      message: `${label} exceeds the D1 row size limit`,
    });
  }
}

function assertValueSize(
  value: unknown,
  label: string,
  seen: Set<object>,
): void {
  if (typeof value === 'string') {
    if (textEncoder.encode(value).byteLength > D1_MAX_ROW_BYTES) {
      throw new HostedPayloadTooLarge({
        message: `${label} exceeds the D1 value size limit`,
      });
    }
    return;
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > D1_MAX_ROW_BYTES) {
      throw new HostedPayloadTooLarge({
        message: `${label} exceeds the D1 value size limit`,
      });
    }
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    throw new HostedPayloadTooLarge({
      message: `${label} contains a cycle`,
    });
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertValueSize(item, label, seen);
  } else {
    for (const item of Object.values(value)) {
      assertValueSize(item, label, seen);
    }
  }
  seen.delete(value);
}

export function assertD1StatementLimits(
  statement: string,
  parameters: readonly unknown[] = [],
): void {
  if (textEncoder.encode(statement).byteLength > D1_MAX_SQL_BYTES) {
    throw new HostedPayloadTooLarge({
      message: 'D1 statement exceeds the SQL size limit',
    });
  }
  if (parameters.length > D1_MAX_BIND_PARAMETERS) {
    throw new HostedPayloadTooLarge({
      message: 'D1 statement exceeds the parameter limit',
    });
  }
}

export function assertHostedBatchLimit(
  count: number,
  kind: 'change' | 'import',
): void {
  const limit =
    kind === 'change' ? HOSTED_BATCH_CHANGE_LIMIT : HOSTED_IMPORT_BATCH_LIMIT;
  if (count > limit) {
    throw new HostedPayloadTooLarge({
      message: `${kind === 'change' ? 'Change' : 'Import'} batches must contain ${limit} rows or fewer`,
    });
  }
}
