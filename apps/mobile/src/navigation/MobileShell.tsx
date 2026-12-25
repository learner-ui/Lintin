import { memo, useMemo, useState, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard, KeyboardResize } from '@capacitor/keyboard';
import { createEpisodeChatKeyboardScope } from '../chat/episode-chat-keyboard-scope';
import { Shell } from '../../../../web/components/Shell';
import { ShellPlatformProvider, type ShellImageProps, type ShellLinkProps } from '../../../../web/components/ShellPlatform';
import { isUnmodifiedPrimaryClick, readCachedCloudCredits, warmMobileRouteData } from './mobile-route-intent';
import { mobileShellHref, shouldNavigateInApp } from './shell-navigation';
import { useCloudMode } from '../cloud/CloudModeProvider';
import { cloudPlugin } from '../cloud/cloud-client';
import { ActionNotice } from '../../../../web/components/ActionNotice';

const acquireOverlayKeyboard = createEpisodeChatKeyboardScope({ setResizeMode: ({ mode }) =>
  Keyboard.setResizeMode({ mode: mode === 'none' ? KeyboardResize.None : KeyboardResize.Native }) });

function MobileShellImage({ priority, ...props }: ShellImageProps) {
  return <img {...props} loading={priority ? 'eager' : 'lazy'} decoding="async" />;
}

/** Same product DOM and motion; the route owner supplies native navigation + 0ms intent warming. */
export const MobileShell = memo(function MobileShell({ pathname, navigate, back, openHotkeys, children }: {
  pathname: string; navigate: (href: string) => void; back: () => void;
  openHotkeys: () => void; children: ReactNode;
}) {
  const { state, select } = useCloudMode();
  const [accountError, setAccountError] = useState({ message: '', sequence: 0 });
  const cloud = useMemo(() => ({
    account: state.authenticated ? { email: state.user.display_name || state.user.email, role: state.user.role, signOut: () => {
      void cloudPlugin.logout().then(select).catch(error => setAccountError(previous => ({ message: error.message, sequence: previous.sequence + 1 })));
    } } : undefined,
    loadCredits: state.authenticated ? (signal: AbortSignal) => readCachedCloudCredits(signal) : null,
    openCheckin: () => navigate('/dashboard/billing'),
  }), [state, navigate, select]);
  const Link = useMemo(() => function MobileShellLink({
    href,
    onTouchStart,
    onPointerDown,
    onFocus,
    onClick,
    ...props
  }: ShellLinkProps) {
    return (
      <a
        {...props}
        href={mobileShellHref(href)}
        onTouchStart={event => {
          onTouchStart?.(event);
          if (!event.defaultPrevented) warmMobileRouteData(href);
        }}
        onPointerDown={event => {
          onPointerDown?.(event);
          if (!event.defaultPrevented && (event.button === undefined || event.button === 0)) {
            warmMobileRouteData(href);
          }
        }}
        onFocus={event => {
          onFocus?.(event);
          if (!event.defaultPrevented) warmMobileRouteData(href);
        }}
        onClick={event => {
          onClick?.(event);
          if (isUnmodifiedPrimaryClick(event, props.target)) {
            warmMobileRouteData(href);
          }
          if (!shouldNavigateInApp(event, href, props.target, props.download)) return;
          event.preventDefault();
          navigate(href);
        }}
      />
    );
  }, [navigate]);
  const platformValue = useMemo(() => ({
    pathname,
    back,
    openHotkeys,
    Link,
    Image: MobileShellImage,
    ...cloud,
    acquireOverlayKeyboard: Capacitor.isNativePlatform() ? acquireOverlayKeyboard : undefined,
  }), [pathname, back, openHotkeys, Link, cloud]);
  return <ShellPlatformProvider value={platformValue}>
    <Shell>{children}</Shell><ActionNotice {...accountError} />
  </ShellPlatformProvider>;
});
