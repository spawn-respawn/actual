// @ts-strict-ignore
import { v4 as uuidv4 } from 'uuid';

import { captureException } from '#platform/exceptions';
import * as fs from '#platform/server/fs';
import * as sqlite from '#platform/server/sqlite';
import * as cloudStorage from '#server/cloud-storage';
import { handlers } from '#server/main';
import * as prefs from '#server/prefs';
import { waitOnSpreadsheet } from '#server/sheet';

export async function importActual(_filepath: string, buffer: Buffer) {
  // Importing Actual files is a special case because we can directly
  // write down the files, but because it doesn't go through the API
  // layer we need to duplicate some of the workflow
  await handlers['close-budget']();

  let id;
  try {
    ({ id } = await cloudStorage.importBuffer(
      { cloudFileId: null, groupId: null },
      buffer,
    ));
  } catch (e) {
    if (e.type === 'FileDownloadError') {
      return { error: e.reason, meta: e.meta };
    }
    throw e;
  }

  // We never want to load cached data from imported files, so
  // delete the cache
  const sqliteDb = await sqlite.openDatabase(
    fs.join(fs.getBudgetDir(id), 'db.sqlite'),
  );
  sqlite.execQuery(
    sqliteDb,
    `
          DELETE FROM kvcache;
          DELETE FROM kvcache_key;
        `,
  );
  sqlite.closeDatabase(sqliteDb);

  // Load the budget, force everything to be computed, and try
  // to upload it as a cloud file
  await handlers['load-budget']({ id });
  await handlers['get-budget-bounds']();
  await waitOnSpreadsheet();
  await cloudStorage.upload().catch(() => {
    // Ignore errors
  });
}

export async function importActualSqlite(filepath: string, buffer: Buffer) {
  await handlers['close-budget']();

  let source;
  try {
    source = await sqlite.openDatabase(buffer);
    const integrity = source.exec('PRAGMA integrity_check')[0]?.values[0]?.[0];
    const tables = new Set(
      source
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('accounts', 'categories', 'category_groups', 'transactions')",
        )[0]
        ?.values.flat()
        .map(String),
    );

    if (
      integrity !== 'ok' ||
      !['accounts', 'categories', 'category_groups', 'transactions'].every(
        table => tables.has(table),
      )
    ) {
      return { error: 'invalid-sqlite-file' };
    }
  } catch {
    return { error: 'invalid-sqlite-file' };
  } finally {
    if (source) {
      sqlite.closeDatabase(source);
    }
  }

  const id = uuidv4();
  const budgetDir = fs.getBudgetDir(id);
  const budgetName =
    filepath
      .split('/')
      .pop()
      ?.replace(/\.(sqlite|db)$/i, '') || 'Imported budget';

  await fs.mkdir(budgetDir);
  try {
    await fs.writeFile(fs.join(budgetDir, 'db.sqlite'), buffer);
    await fs.writeFile(
      fs.join(budgetDir, 'metadata.json'),
      JSON.stringify(prefs.getDefaultPrefs(id, budgetName)),
    );

    const result = await handlers['load-budget']({ id });
    if (result.error) {
      await fs
        .removeDirRecursively(budgetDir)
        .catch(error => captureException(error));
      return { error: result.error };
    }
    return { id };
  } catch (error) {
    await fs
      .removeDirRecursively(budgetDir)
      .catch(cleanupError => captureException(cleanupError));
    throw error;
  }
}
