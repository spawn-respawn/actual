// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('/health', () => {
  it('checks the initial D1 binding', async () => {
    const response = await SELF.fetch('https://example.com/health');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
    expect(response.headers.get('X-Actual-Cloudflare')).toBe('true');
    expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe(
      'same-origin',
    );
    expect(response.headers.get('Cross-Origin-Embedder-Policy')).toBe(
      'require-corp',
    );
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
