import { useCallback, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useWorkspaceNavigationState, type UseWorkspaceNavigationOptions } from '../../../../web/app/dashboard/episodes/[id]/use-workspace-navigation-state';
import { hashRouteURL } from '../navigation/hash-route-url';

const readURL = () => hashRouteURL(new URL(window.location.href));

export function useDeviceWorkspaceNavigation(options: UseWorkspaceNavigationOptions & { getActiveTime?: () => number }) {
  const { getActiveTime, ...baseOptions } = options;
  const getActiveTimeRef = useRef(getActiveTime);
  getActiveTimeRef.current = getActiveTime;
  const location = useLocation(), navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const replace = useCallback((href: string) => {
    let targetHref = href;
    const readLive = getActiveTimeRef.current;
    if (readLive && href.includes('tab=clips')) {
      const currentUrl = readURL();
      if (!currentUrl.searchParams.has('t')) {
        const liveSeconds = readLive();
        if (Number.isFinite(liveSeconds) && liveSeconds >= 0) {
          const parsed = new URL(href, 'https://lintin.local');
          parsed.searchParams.set('t', String(Math.floor(liveSeconds)));
          targetHref = `${parsed.pathname}${parsed.search}`;
        }
      }
    }
    void navigate(targetHref, { replace: true, preventScrollReset: true, state: location.state });
  }, [navigate, location.state]);
  const router = useMemo(() => ({ replace }), [replace]);
  const locateRequestKey = typeof location.state?.readerRequest === 'string' ? location.state.readerRequest : undefined;
  return useWorkspaceNavigationState(baseOptions, { router, searchParams, readURL, locateRequestKey });
}
