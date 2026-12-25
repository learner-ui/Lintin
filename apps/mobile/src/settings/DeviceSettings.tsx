// Route stylesheets first, in web/app/dashboard/settings/layout.tsx order: the layout's CSS precedes the page
// components' own CSS (developer-settings.css, demo badge) in the cascade, exactly as on Web.
import '../../../../web/app/settings-alignment.css';
import '../../../../web/app/settings-asr.css';
import '../../../../web/app/settings-provider.css';
import '../../../../web/app/settings-llm.css';
import '../../../../web/app/dashboard/settings/settings-controls.css';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router';
import { SettingsPageSurface } from '../../../../web/app/dashboard/settings/settings-page-surface';
import type { SettingsLocation } from '../../../../web/app/dashboard/settings/use-settings-section';
import { CloudAccountPanel } from '../cloud/CloudAccount';
import { useCloudMode } from '../cloud/CloudModeProvider';
import { DeviceDeveloperSettings } from './DeviceDeveloperSettings';
import { DeviceMemberSettings } from './DeviceMemberSettings';

/** `?section=` lives in the HashRouter route (`#/dashboard/settings?section=…`), not in the document search. */
export function hashSettingsSection(hash: string) {
  return new URLSearchParams(hash.split('?')[1] ?? '').get('section');
}

/** The hosted Settings page on the device; administrators manage server providers, ASR pool and users. */
export function DeviceSettings() {
  const { state } = useCloudMode();
  const isAdmin = state.authenticated && state.user.role === 'admin';
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => { navigateRef.current = navigate; });
  const location = useMemo<SettingsLocation>(() => ({
    read: () => hashSettingsSection(window.location.hash),
    subscribe: onTraverse => {
      window.addEventListener('popstate', onTraverse);
      return () => window.removeEventListener('popstate', onTraverse);
    },
    push: section => navigateRef.current(`/dashboard/settings?section=${section}`),
    exitToIndex: viaBack => { if (viaBack) navigateRef.current(-1); else navigateRef.current('/dashboard/settings', { replace: true }); },
  }), []);
  return (
    <SettingsPageSurface
      hosted
      location={location}
      showDeveloper={isAdmin}
      developer={isAdmin ? <DeviceDeveloperSettings /> : null}
      members={isAdmin ? <DeviceMemberSettings /> : undefined}
      account={<CloudAccountPanel />}
    />
  );
}
