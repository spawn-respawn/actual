import { readFile } from 'node:fs/promises';

const packageDirectory = new URL('..', import.meta.url);
const productionConfig = parseJsonc(
  await readFile(
    new URL('wrangler.astro-production.jsonc', packageDirectory),
    'utf8',
  ),
);
const apiConfig = await readFile(
  new URL('wrangler.jsonc', packageDirectory),
  'utf8',
);
const productionSection = apiConfig.match(
  /"production"\s*:\s*\{([\s\S]*?)\n\s*\},\n\s*\},\n\s*"d1_databases"/,
)?.[1];
const apiDatabaseId = productionSection?.match(
  /"database_id"\s*:\s*"([^"]+)"/,
)?.[1];
const astroDatabaseId = productionConfig.d1_databases?.[0]?.database_id;

if (productionConfig.vars?.ENVIRONMENT !== 'production') {
  throw new Error('Production Astro config must set ENVIRONMENT=production');
}
if (productionConfig.vars?.SINGLE_USER_TOKEN) {
  throw new Error('Production owner token must be a Worker secret, not a var');
}
if (
  !apiDatabaseId ||
  !astroDatabaseId ||
  apiDatabaseId !== astroDatabaseId ||
  !/^[a-f0-9-]{36}$/.test(astroDatabaseId) ||
  astroDatabaseId.startsWith('00000000-')
) {
  throw new Error(
    'Production API and Astro configs must share a real D1 database id',
  );
}
if (!productionConfig.assets?.run_worker_first?.includes('/')) {
  throw new Error(
    'Production frontend must route document requests to its Worker',
  );
}

process.stdout.write(
  `Verified production Astro config with D1 database ${astroDatabaseId}.\n`,
);

function parseJsonc(text) {
  let output = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (character === '\n') {
        inLineComment = false;
        output += character;
      }
      continue;
    }
    if (inBlockComment) {
      if (character === '*' && next === '/') {
        inBlockComment = false;
        index++;
      }
      continue;
    }
    if (inString) {
      output += character;
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === '/' && next === '/') {
      inLineComment = true;
      index++;
      continue;
    }
    if (character === '/' && next === '*') {
      inBlockComment = true;
      index++;
      continue;
    }
    output += character;
  }
  return JSON.parse(output.replace(/,\s*([}\]])/g, '$1'));
}
