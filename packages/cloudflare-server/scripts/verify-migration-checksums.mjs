import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const migrationsDirectory = fileURLToPath(
  new URL('../migrations/', import.meta.url),
);
const checksumsPath = fileURLToPath(
  new URL('../migrations/checksums.json', import.meta.url),
);
const checksums = JSON.parse(await readFile(checksumsPath, 'utf8'));
const migrationNames = (await readdir(migrationsDirectory))
  .filter(name => name.endsWith('.sql'))
  .sort();

if (migrationNames.length !== Object.keys(checksums).length) {
  throw new Error('Migration checksum manifest does not match migration files');
}

for (const name of migrationNames) {
  const checksum = createHash('sha256')
    .update(await readFile(new URL(name, `file://${migrationsDirectory}`)))
    .digest('hex');

  if (checksums[name] !== checksum) {
    throw new Error(`Checksum mismatch for migration ${name}`);
  }
}
