import * as fs from '#platform/server/fs';

import { parseStatement } from './parse-statement';
import type { ParseFileOptions, ParseFileResult } from './parse-statement';

export type { ParseFileOptions, ParseFileResult } from './parse-statement';

export async function parseFile(
  filepath: string,
  options: ParseFileOptions = {},
): Promise<ParseFileResult> {
  if (!/\.(?:csv|tsv|qif|ofx|qfx|xml)$/i.test(filepath)) {
    return {
      errors: [{ message: 'Invalid file type', internal: '' }],
      transactions: [],
    };
  }
  return parseStatement(filepath, await fs.readFile(filepath), options);
}
