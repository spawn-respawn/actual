import astro from '@astrojs/cloudflare/entrypoints/server';

import { catchUpSchedules } from '#server/schedule-post';
import type { Env } from '../src/index';

// Cloudflare expects the Worker handlers on the default export.
// oxlint-disable-next-line import/no-default-export
export default {
  ...astro,
  async scheduled(controller, env) {
    await catchUpSchedules(env.DB, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
