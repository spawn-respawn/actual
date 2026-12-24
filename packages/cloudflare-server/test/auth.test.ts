// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { authenticateHostedRequest } from '../src/auth/hosted-auth';
import type { Env as WorkerEnv } from '../src/index';

const workerEnv = env as unknown as WorkerEnv;
const origin = 'https://example.com';
const bcryptHash =
  '$2b$04$l1QzRJ8E8OELFgJFfbbbBO99DmT1JN7des3DLf/gIdApNIIEgYGIK';
const argon2idHash =
  '$argon2id$v=19$m=47104,t=1,p=1$IClJ94Etew0IZ3spAb3cdA$AQ/eKCvGBDDCpLBqpp8b6ICIgCitJOIKYgt+abuHXxw';

beforeAll(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, user_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'BASIC' CHECK (role IN ('BASIC', 'ADMIN')),
        enabled INTEGER NOT NULL DEFAULT 1, owner INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auth_methods (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method TEXT NOT NULL, credential TEXT NOT NULL, metadata TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, method)
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        auth_method TEXT NOT NULL, expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS server_prefs (
        key TEXT PRIMARY KEY, value TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS auth_rate_limits (
        key TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
        attempts INTEGER NOT NULL CHECK (attempts >= 0)
      )`,
    ),
  ]);
});

beforeEach(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM auth_rate_limits'),
    workerEnv.DB.prepare('DELETE FROM server_prefs'),
    workerEnv.DB.prepare('DELETE FROM sessions'),
    workerEnv.DB.prepare('DELETE FROM auth_methods'),
    workerEnv.DB.prepare('DELETE FROM users'),
  ]);
});

describe('legacy token migration gate', () => {
  it('rejects the static token when legacy fallback is disabled', async () => {
    const request = new Request('https://example.com/budget/snapshot', {
      headers: { Authorization: 'Bearer development-token' },
    });
    const response = await authenticateHostedRequest(request, {
      DB: workerEnv.DB,
      SINGLE_USER_TOKEN: 'development-token',
      DISABLE_LEGACY_SINGLE_USER_TOKEN: 'true',
    });
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(401);
  });
});

describe('account auth parity', () => {
  it('bootstraps, validates, changes password, and logs out', async () => {
    const before = await get('/account/needs-bootstrap');
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      status: 'ok',
      data: {
        bootstrapped: false,
        loginMethod: 'password',
        availableLoginMethods: [
          { method: 'password', active: true, displayName: 'Password' },
        ],
        multiuser: false,
      },
    });

    const bootstrap = await post('/account/bootstrap', {
      password: 'correct horse',
    });
    expect(bootstrap.status).toBe(200);
    const bootstrapBody = (await bootstrap.json()) as {
      status: string;
      data: { token: string };
    };
    expect(bootstrapBody.status).toBe('ok');
    const token = bootstrapBody.data.token;
    expect(token).toMatch(/^[a-f0-9]{64}$/);

    const after = await get('/account/needs-bootstrap');
    expect(await after.json()).toEqual(
      expect.objectContaining({
        status: 'ok',
        data: expect.objectContaining({ bootstrapped: true }),
      }),
    );
    const methods = await get('/account/login-methods');
    expect(await methods.json()).toEqual({
      status: 'ok',
      methods: [{ method: 'password', active: true, displayName: 'Password' }],
    });

    const validate = await get('/account/validate', {
      'X-ACTUAL-TOKEN': token,
    });
    expect(validate.status).toBe(200);
    await expect(validate.json()).resolves.toEqual({
      status: 'ok',
      data: {
        validated: true,
        userName: '',
        permission: 'ADMIN',
        userId: expect.any(String),
        displayName: '',
        loginMethod: 'password',
        prefs: {},
      },
    });

    const invalidPrefs = await post(
      '/account/server-prefs',
      { prefs: 'invalid' },
      { 'X-ACTUAL-TOKEN': token },
    );
    expect(invalidPrefs.status).toBe(400);
    await expect(invalidPrefs.json()).resolves.toEqual({
      status: 'error',
      reason: 'invalid-prefs',
    });
    const prefs = await post(
      '/account/server-prefs',
      { prefs: { 'flags.plugins': true, mode: 'strict' } },
      { 'X-ACTUAL-TOKEN': token },
    );
    expect(prefs.status).toBe(200);
    await expect(prefs.json()).resolves.toEqual({
      status: 'ok',
      data: {},
    });
    await expect(
      workerEnv.DB.prepare(
        'SELECT key, value FROM server_prefs ORDER BY key',
      ).all(),
    ).resolves.toEqual(
      expect.objectContaining({
        results: [
          { key: 'flags.plugins', value: 'true' },
          { key: 'mode', value: 'strict' },
        ],
      }),
    );

    const validateWithPrefs = await get('/account/validate', {
      'X-ACTUAL-TOKEN': token,
    });
    await expect(validateWithPrefs.json()).resolves.toEqual(
      expect.objectContaining({
        status: 'ok',
        data: expect.objectContaining({
          prefs: { 'flags.plugins': 'true', mode: 'strict' },
        }),
      }),
    );

    const changed = await post(
      '/account/change-password',
      { password: 'battery staple' },
      { 'X-ACTUAL-TOKEN': token },
    );
    expect(changed.status).toBe(200);

    const oldLogin = await post('/account/login', {
      password: 'correct horse',
    });
    expect(oldLogin.status).toBe(400);
    const newLogin = await post('/account/login', {
      password: 'battery staple',
    });
    expect(newLogin.status).toBe(200);
    const newToken = ((await newLogin.json()) as { data: { token: string } })
      .data.token;
    expect(newToken).not.toBe(token);

    const stale = await get('/account/validate', {
      'X-ACTUAL-TOKEN': token,
    });
    expect(stale.status).toBe(401);
    const logout = await post(
      '/account/logout',
      {},
      {
        'X-ACTUAL-TOKEN': newToken,
      },
    );
    expect(logout.status).toBe(200);
    const loggedOut = await get('/account/validate', {
      'X-ACTUAL-TOKEN': newToken,
    });
    expect(loggedOut.status).toBe(401);
  });

  it('rejects invalid bootstrap combinations and repeated bootstrap', async () => {
    for (const body of [
      {},
      { openId: { issuer: 'https://example.com' } },
      { password: '', openId: { issuer: 'https://example.com' } },
      { password: '' },
    ]) {
      const response = await post('/account/bootstrap', body);
      expect(response.status).toBe(400);
    }
    const first = await post('/account/bootstrap', { password: 'first pass' });
    expect(first.status).toBe(200);
    const second = await post('/account/bootstrap', {
      password: 'second pass',
    });
    expect(second.status).toBe(400);
    await expect(second.json()).resolves.toEqual({
      status: 'error',
      reason: 'already-bootstrapped',
    });
  });

  it('upgrades legacy bcrypt and argon2id hashes on login', async () => {
    for (const [index, [hash, password]] of [
      [bcryptHash, 'correct horse'],
      [argon2idHash, 'battery staple'],
    ].entries()) {
      await workerEnv.DB.batch([
        workerEnv.DB.prepare(
          `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
           VALUES (?, ?, ?, 'ADMIN', 1, 1)`,
        ).bind(`owner-${index}`, '', ''),
        workerEnv.DB.prepare(
          `INSERT INTO auth_methods (id, user_id, method, credential)
           VALUES (?, ?, 'password', ?)`,
        ).bind(`auth-${index}`, `owner-${index}`, hash),
      ]);
      const response = await post('/account/login', { password });
      expect(response.status).toBe(200);
      const token = ((await response.json()) as { data: { token: string } })
        .data.token;
      const valid = await get('/account/validate', {
        'X-ACTUAL-TOKEN': token,
      });
      expect(valid.status).toBe(200);
      const credential = await workerEnv.DB.prepare(
        `SELECT credential FROM auth_methods WHERE user_id = ?`,
      )
        .bind(`owner-${index}`)
        .first<{ credential: string }>();
      expect(credential?.credential).toMatch(/^pbkdf2-sha256\$/);
      await workerEnv.DB.batch([
        workerEnv.DB.prepare('DELETE FROM auth_methods'),
        workerEnv.DB.prepare('DELETE FROM sessions'),
        workerEnv.DB.prepare('DELETE FROM users'),
        workerEnv.DB.prepare('DELETE FROM auth_rate_limits'),
      ]);
    }
  });

  it('expires sessions and rejects disabled users', async () => {
    const bootstrap = await post('/account/bootstrap', {
      password: 'expire me',
    });
    const token = ((await bootstrap.json()) as { data: { token: string } }).data
      .token;
    await workerEnv.DB.prepare('UPDATE sessions SET expires_at = 1').run();
    const expired = await get('/account/validate', {
      'X-ACTUAL-TOKEN': token,
    });
    expect(expired.status).toBe(401);
    await expect(expired.json()).resolves.toEqual({
      status: 'error',
      reason: 'token-expired',
    });

    await workerEnv.DB.batch([
      workerEnv.DB.prepare('UPDATE users SET enabled = 0'),
      workerEnv.DB.prepare('UPDATE sessions SET expires_at = -1'),
    ]);
    const disabled = await get('/account/validate', {
      'X-ACTUAL-TOKEN': token,
    });
    expect(disabled.status).toBe(401);
  });

  it('rate limits failed login and bootstrap attempts by client IP', async () => {
    const headers = { 'CF-Connecting-IP': '203.0.113.10' };
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await post(
        '/account/login',
        { password: 'wrong' },
        headers,
      );
      expect(response.status).toBe(400);
    }
    const limited = await post(
      '/account/login',
      { password: 'wrong' },
      headers,
    );
    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toEqual({
      status: 'error',
      reason: 'too-many-requests',
    });
    const bootstrap = await post(
      '/account/bootstrap',
      { password: 'new password' },
      headers,
    );
    expect(bootstrap.status).toBe(429);
    const otherIp = await get('/account/needs-bootstrap', {
      'CF-Connecting-IP': '203.0.113.11',
    });
    expect(otherIp.status).toBe(200);
  });

  it('rejects non-admin and non-password sessions for password changes', async () => {
    await post('/account/bootstrap', { password: 'first pass' });
    const login = await post('/account/login', { password: 'first pass' });
    const adminToken = ((await login.json()) as { data: { token: string } })
      .data.token;

    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
         VALUES ('basic', 'basic', 'Basic', 'BASIC', 1, 0)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
         VALUES (?, 'basic', 'password', -1)`,
      ).bind(await sha256('basic-token')),
    ]);
    const basic = await post(
      '/account/change-password',
      { password: 'other pass' },
      { 'X-ACTUAL-TOKEN': 'basic-token' },
    );
    expect(basic.status).toBe(403);
    await expect(basic.json()).resolves.toEqual({
      status: 'error',
      reason: 'forbidden',
      details: 'permission-not-found',
    });

    await workerEnv.DB.prepare(
      `UPDATE sessions SET auth_method = 'openid' WHERE user_id <> 'basic'`,
    ).run();
    const openid = await post(
      '/account/change-password',
      { password: 'other pass' },
      { 'X-ACTUAL-TOKEN': adminToken },
    );
    expect(openid.status).toBe(403);
    await expect(openid.json()).resolves.toEqual({
      status: 'error',
      reason: 'forbidden',
      details: 'password-auth-not-active',
    });
    await workerEnv.DB.prepare(
      `UPDATE sessions SET auth_method = 'password' WHERE user_id <> 'basic'`,
    ).run();

    const empty = await post(
      '/account/change-password',
      { password: '' },
      { 'X-ACTUAL-TOKEN': adminToken },
    );
    expect(empty.status).toBe(400);
    await expect(empty.json()).resolves.toEqual({
      status: 'error',
      reason: 'invalid-password',
    });
  });
});

async function get(path: string, headers: Record<string, string> = {}) {
  return SELF.fetch(`${origin}${path}`, { headers });
}

async function post(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return SELF.fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
