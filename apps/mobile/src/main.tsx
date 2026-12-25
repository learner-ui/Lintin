import './navigation/web-shell-styles';
import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { LanguageProvider } from '../../../web/components/LanguageProvider';
import { invalidateDiscoveryCache } from '../../../web/features/discovery/use-discovery-cache';
import { MobileRoutes } from './navigation/MobileRoutes';
import { NativeKeyboardChrome } from './navigation/NativeKeyboardChrome';
import { NativeSystemBars } from './navigation/NativeSystemBars';
import { MobilePlaybackProvider } from './player/MobilePlaybackProvider';
import { MobilePlaybackShell } from './player/MobilePlaybackShell';
import { PlaybackDiagnosticLifecycle } from './player/PlaybackDiagnosticLifecycle';
import './shell.css';
import './navigation/native-viewport.css';
import { clearCloudClipsCache } from './clips/native-clips';
import { formatCloudCacheScope } from './cloud/cloud-client';
import { clearCloudEpisodeDetailCache } from './cloud/cloud-episode-detail';
import { wipeCloudPersistentCache } from './cloud/cloud-persistent-cache';
import { CloudModeProvider, useCloudMode } from './cloud/CloudModeProvider';
import { clearCloudLibraryCache } from './library/native-library';

if (Capacitor.isNativePlatform()) {
  void Keyboard.setAccessoryBarVisible({ isVisible: false })
    .catch(() => console.warn('Native keyboard accessory configuration failed.'));
}

if (typeof document !== 'undefined') {
  const syncDocumentVisibilityState = () => {
    document.documentElement.toggleAttribute('data-page-hidden', document.visibilityState === 'hidden');
  };
  syncDocumentVisibilityState();
  document.addEventListener('visibilitychange', syncDocumentVisibilityState);
}

function AuthenticatedShellRouter() {
  const { state } = useCloudMode();
  const cacheScope = formatCloudCacheScope(
    state.authenticated ? state.scope : null,
    state.authenticated ? state.user : null,
    state.origin,
  );
  const prevCacheScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const previousCacheScope = prevCacheScopeRef.current;
    prevCacheScopeRef.current = cacheScope;
    if (!state.authenticated || (previousCacheScope !== null && previousCacheScope !== cacheScope)) {
      wipeCloudPersistentCache();
      clearCloudEpisodeDetailCache();
      clearCloudLibraryCache();
      clearCloudClipsCache();
      invalidateDiscoveryCache();
    }
  }, [state.authenticated, cacheScope]);
  if (!state.authenticated) return <MobileRoutes />;
  return (
    <MobilePlaybackProvider key={state.scope}>
      <MobilePlaybackShell>
        <MobileRoutes />
      </MobilePlaybackShell>
    </MobilePlaybackProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <PlaybackDiagnosticLifecycle />
      <NativeSystemBars />
      <NativeKeyboardChrome />
      <HashRouter>
        <CloudModeProvider>
          <AuthenticatedShellRouter />
        </CloudModeProvider>
      </HashRouter>
    </LanguageProvider>
  </StrictMode>,
);
