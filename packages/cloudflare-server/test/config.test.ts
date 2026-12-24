import { describe, expect, it } from 'vitest';

import { loadRuntimeConfig } from '../src/ops/config';
import { applySecurityHeaders } from '../src/ops/security-headers';

describe('loadRuntimeConfig', () => {
  it('defaults to development only when the environment binding is absent', () => {
    expect(loadRuntimeConfig({})).toEqual({ isProduction: false });
    expect(loadRuntimeConfig({ ENVIRONMENT: 'development' })).toEqual({
      isProduction: false,
    });
    expect(() => loadRuntimeConfig({ ENVIRONMENT: '' })).toThrow(
      'ENVIRONMENT must be development or production',
    );
  });

  it('requires the single-user token in production', () => {
    expect(() => loadRuntimeConfig({ ENVIRONMENT: 'production' })).toThrow(
      'SINGLE_USER_TOKEN must be at least 16 characters in production',
    );
  });

  it('accepts 16-character owner tokens but rejects 15-character tokens', () => {
    expect(
      loadRuntimeConfig({
        ENVIRONMENT: 'production',
        SINGLE_USER_TOKEN: 'x'.repeat(16),
      }),
    ).toEqual({ isProduction: true });
    expect(() =>
      loadRuntimeConfig({
        ENVIRONMENT: 'production',
        SINGLE_USER_TOKEN: 'x'.repeat(15),
      }),
    ).toThrow(/at least 16 characters/);
  });

  it('rejects unsupported environments', () => {
    expect(() => loadRuntimeConfig({ ENVIRONMENT: 'test' })).toThrow(
      'ENVIRONMENT must be development or production',
    );
  });
});

describe('applySecurityHeaders', () => {
  it('adds HSTS only in production', () => {
    const response = applySecurityHeaders(new Response(), {
      isProduction: true,
    });

    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=63072000; includeSubDomains; preload',
    );

    const developmentResponse = applySecurityHeaders(new Response(), {
      isProduction: false,
    });

    expect(developmentResponse.headers.has('Strict-Transport-Security')).toBe(
      false,
    );
  });
});
