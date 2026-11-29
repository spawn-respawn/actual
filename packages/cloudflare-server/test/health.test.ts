// Miniflare provides this virtual module to Worker test files.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

it('does not serve frontend routes or assets', async () => {
  for (const path of ['/', '/budget', '/static/app.js']) {
    const response = await SELF.fetch(`https://example.com${path}`);
    expect(response.status).toBe(404);
  }
});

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

describe('/list-user-files', () => {
  it('returns the single hosted budget in compatible shape', async () => {
    const response = await SELF.fetch('https://example.com/list-user-files', {
      headers: { 'X-ACTUAL-TOKEN': 'development-token' },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: 'ok',
      data: [
        {
          deleted: false,
          fileId: 'hosted-budget',
          groupId: 'hosted-budget',
          name: 'Hosted Budget',
          encryptKeyId: '',
          owner: 'single-user',
          usersWithAccess: [],
        },
      ],
    });
  });
});
