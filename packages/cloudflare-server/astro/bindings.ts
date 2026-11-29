// The Worker runtime provides this virtual module.
// oxlint-disable-next-line actual/no-extraneous-dependencies
import { env } from 'cloudflare:workers';

import type { Env } from '../src/index';

export const bindings: Partial<Env> = env;
