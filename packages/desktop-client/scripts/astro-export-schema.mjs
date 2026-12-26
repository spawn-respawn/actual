import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { defaultDbPath } from '@actual-app/core/default-filesystem';
import { runnerImport } from 'vite';

// Load core's TypeScript with the Node API platform. Its filesystem locates
// migrations relative to the API bundle, alongside default-db.sqlite.
async function loadCoreModule(name) {
  const { module } = await runnerImport(`@actual-app/core/${name}`, {
    define: { __dirname: JSON.stringify(dirname(defaultDbPath)) },
    environments: {
      inline: {
        resolve: { conditions: ['api'], noExternal: ['@actual-app/core'] },
      },
    },
  });
  return module;
}

export async function actualExportSchema() {
  const [migrations, aql, sqlite] = await Promise.all([
    loadCoreModule('server/migrate/migrations'),
    loadCoreModule('server/aql/index'),
    loadCoreModule('platform/server/sqlite'),
  ]);
  const db = sqlite.openDatabase(readFileSync(defaultDbPath));
  try {
    await migrations.migrate(db);
    // Core creates AQL views after migrations, not in the migrations themselves.
    db.exec(aql.makeViews(aql.schema, aql.schemaConfig));

    // SQLite recreates autoindexes with their tables and stats tables with
    // ANALYZE. Never copy seed rows, generated dashboard IDs, or statistics.
    const definitions = db
      .prepare(
        `SELECT sql FROM sqlite_master
         WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
         ORDER BY rowid`,
      )
      .pluck()
      .all();
    const ids = await migrations.getAppliedMigrations(db);
    return (
      [
        ...definitions,
        'ANALYZE sqlite_master',
        ...ids.map(id => `INSERT INTO __migrations__ (id) VALUES (${id})`),
      ].join(';\n') + ';\n'
    );
  } finally {
    sqlite.closeDatabase(db);
  }
}
