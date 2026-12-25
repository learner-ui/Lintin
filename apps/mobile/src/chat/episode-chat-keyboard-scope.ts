type ResizeMode = 'none' | 'native';
interface KeyboardResizePort { setResizeMode(options: { mode: ResizeMode }): Promise<void> }

/** Chat already sizes its reading area from will-show geometry. Resizing the
 * WebView as well exposes an unpainted strip during dismissal. Only this modal
 * leases overlay mode; all other routes retain the accepted Native policy. */
export function createEpisodeChatKeyboardScope(keyboard: KeyboardResizePort,
  warn: () => void = () => console.warn('Episode chat keyboard resize mode could not be updated.')) {
  let pending = Promise.resolve();
  const apply = (mode: ResizeMode) => {
    pending = pending.then(() => keyboard.setResizeMode({ mode })).catch(warn);
    return pending;
  };
  return () => {
    const ready = apply('none');
    let released = false;
    return { ready, release() {
      if (released) return;
      released = true;
      // Serialize restoration after a slow acquisition; close/refocus cannot
      // leave a late "none" completion active on Search or Library Ask.
      void apply('native');
    } };
  };
}
