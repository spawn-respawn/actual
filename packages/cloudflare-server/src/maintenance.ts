export type MaintenanceEnv = {
  DB: D1Database;
  SNAPSHOTS?: R2Bucket;
  FILES?: R2Bucket;
  SNAPSHOT_RETENTION_DAYS?: string | number;
  SNAPSHOT_ORPHAN_GRACE_MS?: string | number;
};

export type CleanupResult = {
  expiredSessions: number;
  oldRateLimits: number;
  failedImports: number;
  expiredSnapshots: number;
  orphanSnapshots: number;
};

export async function runOperationalCleanup(
  env: MaintenanceEnv,
  now = Date.now(),
): Promise<CleanupResult> {
  const nowSeconds = Math.floor(now / 1000);
  const sessionResult = await env.DB.prepare(
    'DELETE FROM sessions WHERE expires_at <> -1 AND expires_at <= ?',
  )
    .bind(nowSeconds)
    .run();
  const rateResult = await env.DB.prepare(
    'DELETE FROM auth_rate_limits WHERE window_start < ?',
  )
    .bind(nowSeconds - 24 * 60 * 60)
    .run();

  const importCutoff = sqliteTimestamp(now - 24 * 60 * 60 * 1000);
  const staleImports = await env.DB.prepare(
    `SELECT id FROM import_runs
     WHERE status = 'started' AND started_at <= ?
     ORDER BY started_at LIMIT 100`,
  )
    .bind(importCutoff)
    .all<{ id: string }>();
  let failedImports = 0;
  for (const row of staleImports.results) {
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM budget_import_accounts WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        'DELETE FROM budget_import_category_groups WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        'DELETE FROM budget_import_categories WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        'DELETE FROM budget_import_payees WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        'DELETE FROM budget_import_transactions WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        'DELETE FROM budget_import_records WHERE import_id = ?',
      ).bind(row.id),
      env.DB.prepare(
        `UPDATE import_runs SET status = 'failed',
           completed_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'started'`,
      ).bind(row.id),
    ]);
    failedImports++;
  }

  const bucket = env.FILES ?? env.SNAPSHOTS ?? null;
  let expiredSnapshots = 0;
  let orphanSnapshots = 0;
  if (bucket !== null) {
    const retentionDays = parsePositiveNumber(env.SNAPSHOT_RETENTION_DAYS, 30);
    const cutoff = sqliteTimestamp(now - retentionDays * 24 * 60 * 60 * 1000);
    const snapshots = await env.DB.prepare(
      `SELECT id, key, created_at FROM budget_snapshots
       WHERE file_id = 'hosted-budget'
       ORDER BY created_at DESC, revision DESC`,
    ).all<{ id: string; key: string; created_at: string }>();
    for (let index = 1; index < snapshots.results.length; index++) {
      const snapshot = snapshots.results[index];
      if (snapshot.created_at >= cutoff) continue;
      await bucket.delete(snapshot.key);
      await env.DB.prepare('DELETE FROM budget_snapshots WHERE id = ?')
        .bind(snapshot.id)
        .run();
      expiredSnapshots++;
    }

    const knownKeys = new Set(
      (
        await env.DB.prepare(
          `SELECT key FROM budget_snapshots WHERE file_id = 'hosted-budget'`,
        ).all<{ key: string }>()
      ).results.map(row => row.key),
    );
    const orphanGraceMs = parseNonNegativeNumber(
      env.SNAPSHOT_ORPHAN_GRACE_MS,
      60 * 60 * 1000,
    );
    let cursor: string | undefined;
    let pages = 0;
    do {
      const listed = await bucket.list({
        prefix: 'budgets/hosted-budget/snapshots/',
        cursor,
      });
      for (const object of listed.objects) {
        if (
          !knownKeys.has(object.key) &&
          object.uploaded.getTime() <= now - orphanGraceMs
        ) {
          await bucket.delete(object.key);
          orphanSnapshots++;
        }
      }
      cursor = listed.truncated ? listed.cursor : undefined;
      pages++;
    } while (cursor !== undefined && pages < 100);
  }

  return {
    expiredSessions: sessionResult.meta.changes ?? 0,
    oldRateLimits: rateResult.meta.changes ?? 0,
    failedImports,
    expiredSnapshots,
    orphanSnapshots,
  };
}

function sqliteTimestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function parsePositiveNumber(
  value: string | number | undefined,
  fallback: number,
): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeNumber(
  value: string | number | undefined,
  fallback: number,
): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
