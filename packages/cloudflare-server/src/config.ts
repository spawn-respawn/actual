export type RuntimeConfig = {
  isProduction: boolean;
};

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
    (env.SINGLE_USER_TOKEN?.length ?? 0) < 32
  ) {
    throw new Error(
      'SINGLE_USER_TOKEN must be at least 32 characters in production',
    );
  }

  return { isProduction: environment === 'production' };
}
