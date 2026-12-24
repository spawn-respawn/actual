// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Env as WorkerEnv } from '../src/index';
import {
  clearCorsProxyCacheForTests,
  handleCorsProxyRequest,
} from '../src/ops/cors-proxy';

const workerEnv = env as unknown as WorkerEnv;
const allowlistUrl =
  'https://raw.githubusercontent.com/actualbudget/plugin-store/refs/heads/main/plugins.json';
const token = 'development-token';
const repo = 'https://github.com/user/repo1';

beforeAll(async () => {
  await workerEnv.DB.batch([
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, user_name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'BASIC', enabled INTEGER NOT NULL DEFAULT 1,
        owner INTEGER NOT NULL DEFAULT 0
      )`,
    ),
    workerEnv.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        auth_method TEXT NOT NULL, expires_at INTEGER NOT NULL
      )`,
    ),
  ]);
});

beforeEach(async () => {
  await clearCorsProxyCacheForTests();
  await workerEnv.DB.batch([
    workerEnv.DB.prepare('DELETE FROM sessions'),
    workerEnv.DB.prepare('DELETE FROM users'),
  ]);
});

describe('Cloudflare CORS proxy', () => {
  it('supports preflight and strict request origin allowlists', async () => {
    const envOverride = {
      ...workerEnv,
      CORS_PROXY_ALLOWED_ORIGINS: 'https://plugins.example',
    };
    const { fetcher, calls } = makeFetcher();
    const preflight = await handleCorsProxyRequest(
      new Request('https://example.com/cors-proxy', {
        method: 'OPTIONS',
        headers: { Origin: 'https://plugins.example' },
      }),
      envOverride,
      '/cors-proxy',
      fetcher,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://plugins.example',
    );
    expect(preflight.headers.get('Access-Control-Allow-Methods')).toBe(
      'GET,HEAD,OPTIONS',
    );
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toBe(
      'Content-Type, X-Actual-Token',
    );
    expect(preflight.headers.get('Access-Control-Max-Age')).toBe('600');
    expect(calls).toHaveLength(0);

    const blockedOrigin = await handleCorsProxyRequest(
      request('../src', { Origin: 'https://evil.example' }),
      envOverride,
      '/cors-proxy',
      fetcher,
    );
    expect(blockedOrigin.status).toBe(403);
    await expect(blockedOrigin.json()).resolves.toEqual({
      error: 'Origin not allowed',
    });

    const sameOrigin = await handleCorsProxyRequest(
      request(repo, { Origin: 'https://example.com' }),
      envOverride,
      '/cors-proxy',
      fetcher,
    );
    expect(sameOrigin.status).toBe(200);
  });

  it('requires an owner or persisted session token', async () => {
    const { fetcher, calls } = makeFetcher();
    const missing = await handleCorsProxyRequest(
      new Request(
        `https://example.com/cors-proxy?url=${encodeURIComponent(repo)}`,
      ),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toMatchObject({
      status: 'error',
      reason: 'unauthorized',
      details: 'token-not-found',
    });
    expect(calls).toHaveLength(0);

    const sessionToken = 'session-token';
    const sessionHash = await sha256(sessionToken);
    await workerEnv.DB.batch([
      workerEnv.DB.prepare(
        `INSERT INTO users (id, user_name, display_name, role, enabled, owner)
         VALUES ('owner', '', '', 'ADMIN', 1, 1)`,
      ),
      workerEnv.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, auth_method, expires_at)
         VALUES (?, 'owner', 'password', -1)`,
      ).bind(sessionHash),
    ]);
    const session = await handleCorsProxyRequest(
      request(repo, { 'X-ACTUAL-TOKEN': sessionToken }),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(session.status).toBe(200);
  });

  it('rejects missing, invalid, blocked, and disallowed targets', async () => {
    const { fetcher, calls } = makeFetcher();
    const missingUrl = await handleCorsProxyRequest(
      new Request('https://example.com/cors-proxy', {
        headers: { 'X-ACTUAL-TOKEN': token },
      }),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(missingUrl.status).toBe(400);
    await expect(missingUrl.json()).resolves.toEqual({
      error: 'Missing url parameter',
    });

    const invalidUrl = await handleCorsProxyRequest(
      request('not-a-url'),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(invalidUrl.status).toBe(400);
    await expect(invalidUrl.json()).resolves.toEqual({
      error: 'Invalid url parameter',
    });

    const privateTarget = await handleCorsProxyRequest(
      request('http://127.0.0.1/test'),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(privateTarget.status).toBe(403);
    await expect(privateTarget.json()).resolves.toMatchObject({
      error: 'URL not allowed',
    });

    const unauthorizedTarget = await handleCorsProxyRequest(
      request('https://malicious.com/evil'),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(unauthorizedTarget.status).toBe(403);
    expect(calls.some(call => call.url === 'https://malicious.com/evil')).toBe(
      false,
    );
    expect(calls.filter(call => call.url === allowlistUrl)).toHaveLength(1);
  });

  it('proxies JSON, text, and binary responses with safe headers', async () => {
    const githubApiUrl = 'https://api.github.com/repos/user/repo1';
    const { fetcher, calls } = makeFetcher({
      responses: {
        [githubApiUrl]: () =>
          new Response('{"name":"test","version":"1.0.0"}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        'https://raw.githubusercontent.com/user/repo1/main/file.txt': () =>
          new Response('Hello, world!', {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        'https://github.com/user/repo1/file.bin': () =>
          new Response(new Uint8Array([1, 2, 3, 4, 5]), {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
          }),
        'https://github.com/user/repo1/invalid.json': () =>
          new Response('not valid json', {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
      },
    });
    const corsEnv = {
      ...workerEnv,
      CORS_PROXY_ENABLED: 'true',
      GITHUB_TOKEN: 'github-test-token',
    };
    const origin = 'https://example.com';
    const jsonResponse = await handleCorsProxyRequest(
      request(githubApiUrl, { Origin: origin }),
      corsEnv,
      '/cors-proxy',
      fetcher,
    );
    expect(jsonResponse.status).toBe(200);
    expect(jsonResponse.headers.get('Content-Type')).toContain(
      'application/json',
    );
    expect(jsonResponse.headers.get('Access-Control-Allow-Origin')).toBe(
      origin,
    );
    expect(jsonResponse.headers.get('Cache-Control')).toBe(
      'public, max-age=300',
    );
    await expect(jsonResponse.json()).resolves.toEqual({
      name: 'test',
      version: '1.0.0',
    });
    const githubCall = calls.find(call => call.url === githubApiUrl);
    expect(githubCall).toBeDefined();
    const githubHeaders = new Headers(githubCall?.init?.headers);
    expect(githubHeaders.get('Authorization')).toBe('Bearer github-test-token');
    expect(githubHeaders.get('User-Agent')).toBe('Actual-Budget-Plugin-System');
    expect(githubHeaders.get('X-Actual-Token')).toBeNull();

    const textResponse = await handleCorsProxyRequest(
      request('https://raw.githubusercontent.com/user/repo1/main/file.txt'),
      corsEnv,
      '/cors-proxy',
      fetcher,
    );
    expect(textResponse.status).toBe(200);
    await expect(textResponse.text()).resolves.toBe('Hello, world!');
    expect(textResponse.headers.get('Content-Type')).toContain('text/plain');

    const binaryResponse = await handleCorsProxyRequest(
      request('https://github.com/user/repo1/file.bin'),
      corsEnv,
      '/cors-proxy',
      fetcher,
    );
    expect(binaryResponse.status).toBe(200);
    await expect(binaryResponse.json()).resolves.toEqual({
      data: [1, 2, 3, 4, 5],
      contentType: 'application/octet-stream',
      isBinary: true,
    });

    const invalidJson = await handleCorsProxyRequest(
      request('https://github.com/user/repo1/invalid.json'),
      corsEnv,
      '/cors-proxy',
      fetcher,
    );
    expect(invalidJson.status).toBe(200);
    await expect(invalidJson.text()).resolves.toBe('not valid json');
  });

  it('validates proxied methods and handles allowlist failures', async () => {
    const { fetcher } = makeFetcher();
    const invalidMethod = await handleCorsProxyRequest(
      request(repo, {}, 'POST', { method: ['POST'] }),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(invalidMethod.status).toBe(400);
    await expect(invalidMethod.json()).resolves.toEqual({
      error: 'Invalid method parameter',
    });

    const postMethod = await handleCorsProxyRequest(
      request(repo, {}, 'POST', { method: 'POST' }),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      fetcher,
    );
    expect(postMethod.status).toBe(405);
    await expect(postMethod.json()).resolves.toEqual({
      error: 'Method not allowed',
    });

    await clearCorsProxyCacheForTests();
    const failedAllowlist = await handleCorsProxyRequest(
      request(repo),
      { ...workerEnv, CORS_PROXY_ENABLED: 'true' },
      '/cors-proxy',
      makeFetcher({ allowlistFails: true }).fetcher,
    );
    expect(failedAllowlist.status).toBe(403);
    await expect(failedAllowlist.json()).resolves.toEqual({
      error: 'URL not allowed',
      message: 'Unable to verify allowlist',
    });
  });

  it('caches the allowlist and can be disabled', async () => {
    const { fetcher, calls } = makeFetcher();
    const corsEnv = { ...workerEnv, CORS_PROXY_ENABLED: 'true' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await handleCorsProxyRequest(
        request(repo, {}, 'POST', { headers: { 'X-Test': '1' } }),
        corsEnv,
        '/cors-proxy',
        fetcher,
      );
      expect(response.status).toBe(200);
    }
    expect(calls.filter(call => call.url === allowlistUrl)).toHaveLength(1);
    expect(calls.filter(call => call.url === repo)).toHaveLength(2);

    const disabled = await handleCorsProxyRequest(
      request(repo),
      { ...corsEnv, CORS_PROXY_ENABLED: 'false' },
      '/cors-proxy',
      fetcher,
    );
    expect(disabled.status).toBe(404);
  });

  it('serves through the Worker route and adds a request id', async () => {
    const response = await SELF.fetch(
      'https://example.com/cors-proxy?url=https://github.com/user/repo1',
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('X-Request-Id')).toMatch(/^[a-f0-9-]{36}$/);
    await expect(response.json()).resolves.toMatchObject({
      status: 'error',
      reason: 'unauthorized',
    });
  });
});

function request(
  targetUrl: string,
  headers: Record<string, string> = {},
  method = 'GET',
  body?: Record<string, unknown>,
): Request {
  return new Request(
    `https://example.com/cors-proxy?url=${encodeURIComponent(targetUrl)}`,
    {
      method,
      headers: {
        'X-ACTUAL-TOKEN': token,
        ...headers,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    },
  );
}

function makeFetcher(
  options: {
    repos?: string[];
    allowlistFails?: boolean;
    responses?: Record<
      string,
      (url: string, init?: RequestInit) => Response | Promise<Response>
    >;
  } = {},
): {
  fetcher: typeof fetch;
  calls: Array<{ url: string; init?: RequestInit }>;
} {
  const repos = options.repos ?? [repo];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    calls.push({ url, init });
    if (url === allowlistUrl) {
      if (options.allowlistFails) {
        return new Response('failed', { status: 500 });
      }
      return new Response(
        JSON.stringify(repos.map(repoUrl => ({ url: repoUrl }))),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    const handler = options.responses?.[url];
    if (handler) return handler(url, init);
    return new Response('default response', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  };
  // SAFETY: the mock implements the fetch request signature used by the proxy.
  return { fetcher: fn as unknown as typeof fetch, calls };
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
