import type { APIRoute } from 'astro';

import { forwardHostedEndpoint } from '#astro/hosted-endpoint';

export const GET: APIRoute = ({ request }) =>
  forwardHostedEndpoint(request, '/metrics');
