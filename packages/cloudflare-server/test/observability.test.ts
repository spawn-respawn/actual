// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  observeResponse,
  recordFailure,
  recordRequest,
  requestIdFor,
  resetRuntimeMetricsForTests,
  routeMetricKey,
  runtimeMetrics,
} from '../src/ops/observability';

beforeEach(() => {
  resetRuntimeMetricsForTests();
});

describe('server info, mode, and metrics endpoints', () => {
  it('exposes mode, build info, and metrics with request ids', async () => {
    const mode = await SELF.fetch('https://example.com/mode');
    expect(mode.status).toBe(200);
    expect(mode.headers.get('Content-Type')).toContain('text/plain');
    await expect(mode.text()).resolves.toBe('development');
    expect(mode.headers.get('X-Request-Id')).toMatch(/^[a-f0-9-]{36}$/);

    const info = await SELF.fetch('https://example.com/info');
    expect(info.status).toBe(200);
    await expect(info.json()).resolves.toEqual({
      build: {
        name: '@actual-app/cloudflare-server',
        description: 'Cloudflare-native Actual server',
        version: '0.0.1',
      },
    });

    const metrics = await SELF.fetch('https://example.com/metrics');
    expect(metrics.status).toBe(200);
    const metricsBody = (await metrics.json()) as {
      mem: Record<string, number>;
      uptime: number;
      runtime: string;
      requests: number;
      byStatus: Record<string, number>;
      byRoute: Record<string, unknown>;
      failures: Record<string, number>;
    };
    expect(metricsBody.mem).toEqual({
      rss: 0,
      heapTotal: 0,
      heapUsed: 0,
      external: 0,
      arrayBuffers: 0,
    });
    expect(metricsBody.uptime).toBeGreaterThanOrEqual(0);
    expect(metricsBody.runtime).toBe('cloudflare-worker');

    const correlated = await SELF.fetch('https://example.com/info', {
      headers: { 'X-Request-Id': 'client-request-42' },
    });
    expect(correlated.headers.get('X-Request-Id')).toBe('client-request-42');
    const replacement = await SELF.fetch('https://example.com/info', {
      headers: { 'X-Request-Id': 'invalid id!' },
    });
    expect(replacement.headers.get('X-Request-Id')).toMatch(/^[a-f0-9-]{36}$/);
  });
});

describe('observability helpers', () => {
  it('records request, status, route, and failure metrics', () => {
    recordRequest({ route: '/info', status: 200, durationMs: 12 });
    recordRequest({ route: '/info', status: 500, durationMs: 20 });
    recordFailure('test_failure');
    expect(runtimeMetrics()).toMatchObject({
      requests: 2,
      errors: 1,
      byStatus: { '200': 1, '500': 1 },
      byRoute: {
        '/info': {
          requests: 2,
          errors: 1,
          durationMs: 32,
          maxDurationMs: 20,
        },
      },
      failures: { test_failure: 1 },
    });
  });

  it('derives safe route labels and request ids', () => {
    expect(routeMetricKey('/account/login')).toBe('/account');
    expect(routeMetricKey('/budget/snapshot')).toBe('/budget');
    expect(routeMetricKey('/cors-proxy')).toBe('/cors-proxy');
    expect(routeMetricKey('/unknown/path')).toBe('/other');
    expect(
      requestIdFor(
        new Request('https://example.com', {
          headers: { 'X-Request-Id': 'trace_123' },
        }),
      ),
    ).toBe('trace_123');
    expect(
      requestIdFor(
        new Request('https://example.com', {
          headers: { 'X-Request-Id': 'invalid id!' },
        }),
      ),
    ).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('adds request ids and records responses', () => {
    resetRuntimeMetricsForTests();
    const request = new Request('https://example.com/info');
    const response = observeResponse({
      request,
      requestId: 'request-1',
      route: '/info',
      response: Response.json({ ok: true }),
      startedAt: Date.now(),
      logRequests: false,
    });
    expect(response.headers.get('X-Request-Id')).toBe('request-1');
    expect(response.status).toBe(200);
    expect(runtimeMetrics().byRoute['/info']?.requests).toBe(1);
  });
});
