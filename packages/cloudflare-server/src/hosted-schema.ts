import { Schema } from 'effect';

// Inspect the JSON object without copying arbitrary caller-supplied keys.
export const JsonObject = Schema.declare(
  (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value),
);
