import { describe, expect, it } from 'vitest';

import { loadRuntimeConfig } from '../src/config';
import { applySecurityHeaders } from '../src/security-headers';

describe('loadRuntimeConfig', () => {
  it('requires the single-user token in production', () => {
    expect(() => loadRuntimeConfig({ ENVIRONMENT: 'production' })).toThrow(
      'SINGLE_USER_TOKEN must be at least 32 characters in production',
    );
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
