// This path is served by the authenticated Astro SPA build only.
export const isAstroBudget =
  typeof window !== 'undefined' &&
  /^\/d1(?:\/|$)/.test(window.location.pathname);
