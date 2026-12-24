import { recordFailure } from '#server/ops/observability';

export async function enforceRateLimit(
  db: D1Database,
  request: Request,
  action: string,
  limit: number,
  windowSeconds: number,
): Promise<Response | null> {
  const key = `${action}:${clientIp(request)}`;
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `INSERT INTO auth_rate_limits (key, window_start, attempts)
       VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         attempts = CASE WHEN ? - window_start >= ? THEN 1 ELSE attempts + 1 END,
         window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END
       RETURNING attempts`,
    )
    .bind(key, now, now, windowSeconds, now, windowSeconds, now)
    .first<{ attempts: number }>();
  if ((row?.attempts ?? 1) > limit) {
    recordFailure(`${action}_rate_limited`);
    return Response.json(
      { status: 'error', reason: 'too-many-requests' },
      {
        status: 429,
        headers: {
          'Cache-Control': 'private, no-store',
          'Retry-After': String(windowSeconds),
        },
      },
    );
  }
  return null;
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}
