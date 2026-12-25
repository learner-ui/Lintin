import { useEffect } from 'react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';

/** Follow the resolved shared theme, including explicit light on a dark iOS device. */
export function NativeSystemBars() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let pending = Promise.resolve();
    const apply = () => {
      const theme = document.documentElement.dataset.theme;
      if (theme !== 'light' && theme !== 'dark') return;
      const style = theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
      // Serialize native writes so a late response cannot restore an older theme.
      pending = pending.then(async () => {
        if (!disposed) await SystemBars.setStyle({ style });
      }).catch(() => console.warn('Native status bar theme could not be updated.'));
    };
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    apply();
    return () => { disposed = true; observer.disconnect(); };
  }, []);
  return null;
}
