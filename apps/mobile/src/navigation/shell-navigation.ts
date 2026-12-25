/** Dashboard URLs remain product URLs; only their transport becomes a hash. */
export function mobileShellHref(href: string): string {
  return /^\/dashboard(?:[/?#]|$)/.test(href) ? `#${href}` : href;
}

export function shellPathname(hash: string): string {
  const route = hash.replace(/^#/, '');
  if (!route) return '/dashboard/episodes';
  if (route === 'settings/providers') return '/dashboard/settings';
  const episode = /^episodes\/(\d+)\/transcript$/.exec(route);
  if (episode) return `/dashboard/episodes/${episode[1]}`;
  return /^\/dashboard(?:[/?#]|$)/.test(route) ? route.split(/[?#]/)[0] : '/not-found';
}

export function shouldNavigateInApp(event: {
  defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean;
  shiftKey: boolean; altKey: boolean;
}, href: string, target?: string, download?: unknown): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    && (!target || target === '_self') && (download === undefined || download === false)
    && mobileShellHref(href) !== href;
}
