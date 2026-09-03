import { describe, expect, it } from 'vitest';

import { isCloudflareHealthResponse } from './cloudflare-import';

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
