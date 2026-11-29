import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hasHostedCloudflareBudget,
  isCloudflareHealthResponse,
} from './cloudflare-import';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('isCloudflareHealthResponse', () => {
  it('accepts a healthy Cloudflare response with the platform marker', () => {
    const response = new Response(JSON.stringify({ status: 'ok' }), {
      headers: {
        'Content-Type': 'application/json',
        'X-Actual-Cloudflare': 'true',
      },
    });

    expect(isCloudflareHealthResponse(response)).toBe(true);
  });

  it('rejects a normal server JSON health response', () => {
    const response = new Response(JSON.stringify({ status: 'UP' }), {
      headers: { 'Content-Type': 'application/json' },
    });

    expect(isCloudflareHealthResponse(response)).toBe(false);
  });
});

describe('hasHostedCloudflareBudget', () => {
  it('prompts for a token and checks the hosted snapshot', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'ok' }), {
          headers: { 'X-Actual-Cloudflare': 'true' },
        }),
      )
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(hasHostedCloudflareBudget(() => 'hosted-token')).resolves.toBe(
      true,
    );
    expect(localStorage.getItem('actual-cloudflare-token')).toBe(
      'hosted-token',
    );
    expect(fetchMock).toHaveBeenLastCalledWith('/budget/snapshot', {
      headers: { Authorization: 'Bearer hosted-token' },
      cache: 'no-store',
    });
  });
});
