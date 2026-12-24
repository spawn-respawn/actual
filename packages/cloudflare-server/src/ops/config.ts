import {
  Config,
  ConfigProvider,
  Data,
  Effect,
  Either,
  Option,
  Redacted,
} from 'effect';

export type RuntimeConfig = {
  isProduction: boolean;
};

export const MIN_OWNER_TOKEN_LENGTH = 16;

type ConfigBindings = {
  ENVIRONMENT?: string;
  SINGLE_USER_TOKEN?: string;
};

export class RuntimeConfigError extends Data.TaggedError('RuntimeConfigError')<{
  readonly message: string;
}> {}

const environmentConfig = Config.literal(
  'development',
  'production',
)('ENVIRONMENT').pipe(Config.withDefault('development'));
const ownerTokenConfig = Config.option(Config.redacted('SINGLE_USER_TOKEN'));

export function loadRuntimeConfig(env: ConfigBindings): RuntimeConfig {
  const bindings = new Map<string, string>();
  if (env.ENVIRONMENT !== undefined) {
    bindings.set('ENVIRONMENT', env.ENVIRONMENT);
  }
  if (env.SINGLE_USER_TOKEN !== undefined) {
    bindings.set('SINGLE_USER_TOKEN', env.SINGLE_USER_TOKEN);
  }
  const provider = ConfigProvider.fromMap(bindings);
  const environment = Effect.runSync(
    Effect.either(provider.load(environmentConfig)),
  );
  if (Either.isLeft(environment)) {
    throw new RuntimeConfigError({
      message: 'ENVIRONMENT must be development or production',
    });
  }

  const isProduction = environment.right === 'production';
  if (isProduction) {
    const token = Effect.runSync(provider.load(ownerTokenConfig));
    if (
      Option.isNone(token) ||
      Redacted.value(token.value).length < MIN_OWNER_TOKEN_LENGTH
    ) {
      throw new RuntimeConfigError({
        message: `SINGLE_USER_TOKEN must be at least ${MIN_OWNER_TOKEN_LENGTH} characters in production`,
      });
    }
  }

  return { isProduction };
}
