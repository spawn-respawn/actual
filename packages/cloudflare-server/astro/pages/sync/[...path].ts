import type { APIRoute } from 'astro';

import { forwardHostedEndpoint } from '#astro/hosted-endpoint';

export const ALL: APIRoute = ({ request, params }) =>
  forwardHostedEndpoint(request, `/sync/${params.path ?? ''}`);
