export type RuntimeConfig = {
  isProduction: boolean;
};

export const MIN_OWNER_TOKEN_LENGTH = 16;

type ConfigBindings = {
  ENVIRONMENT?: string;
  SINGLE_USER_TOKEN?: string;
};

export function loadRuntimeConfig(env: ConfigBindings): RuntimeConfig {
  const environment = env.ENVIRONMENT ?? 'development';

  if (environment !== 'development' && environment !== 'production') {
    throw new Error('ENVIRONMENT must be development or production');
  }

  if (
    environment === 'production' &&
    (env.SINGLE_USER_TOKEN?.length ?? 0) < MIN_OWNER_TOKEN_LENGTH
  ) {
    throw new Error(
      `SINGLE_USER_TOKEN must be at least ${MIN_OWNER_TOKEN_LENGTH} characters in production`,
    );
  }

  return { isProduction: environment === 'production' };
}
