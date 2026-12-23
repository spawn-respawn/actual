import { bindings } from '#astro/bindings';
import { serveHostedApi } from '#server/index';

export function forwardHostedEndpoint(
  request: Request,
  pathname: string,
): Promise<Response> {
  return serveHostedApi(request, bindings, pathname);
}
