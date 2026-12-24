import astro from '@astrojs/cloudflare/entrypoints/server';

import { catchUpSchedules } from '#server/budget/schedule-post';
import { runOperationalCleanup } from '#server/ops/maintenance';
import { SyncGroup } from '#server/sync/sync-group';
import type { Env } from '../src/index';

export { SyncGroup };

// Cloudflare expects the Worker handlers on the default export.
// oxlint-disable-next-line import/no-default-export
export default {
  ...astro,
  async scheduled(controller, env) {
    await runOperationalCleanup(env);
    await catchUpSchedules(env.DB, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
