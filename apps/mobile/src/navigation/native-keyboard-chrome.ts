type KeyboardEdge = 'keyboardWillShow' | 'keyboardWillHide' | 'keyboardDidHide';
export interface KeyboardEdgeSource {
  addListener(event: KeyboardEdge, listener: (info?: { keyboardHeight: number }) => void): Promise<{ remove(): Promise<void> | void }>;
}
type LayoutView = Pick<Window, 'innerWidth' | 'innerHeight' | 'addEventListener' | 'removeEventListener'> & { visualViewport?: Pick<VisualViewport, 'scale'> | null };

/** Publish the layout height the page had without the system keyboard
 * (`--native-layout-height`, see native-viewport.css). The keyboard only ever shortens the WebView, so the tallest
 * height seen at the current width is the keyboard-free one; a width change (rotation) starts over. */
export function bindNativeKeyboardChrome(root: HTMLElement, keyboard: KeyboardEdgeSource, view: LayoutView) {
  let disposed = false;
  let hiding = false;
  let keyboardHeight = 0;
  let width = view.innerWidth;
  let height = view.innerHeight;
  const measure = () => {
    // A zoomed viewport must never become the persisted navigation anchor.
    if (Math.abs((view.visualViewport?.scale ?? 1) - 1) > 0.01) return;
    if (view.innerWidth !== width) { width = view.innerWidth; height = view.innerHeight; }
    else height = Math.max(height, view.innerHeight);
    root.style.setProperty('--native-layout-height', `${height}px`);
    root.style.setProperty('--native-visible-height', `${Math.max(0, height - keyboardHeight)}px`);
  };
  measure();
  view.addEventListener('resize', measure);
  const subscriptions = [
    keyboard.addListener('keyboardWillShow', info => {
      if (disposed) return;
      hiding = false;
      keyboardHeight = Math.max(0, info?.keyboardHeight ?? 0);
      root.style.setProperty('--native-keyboard-inset', `${keyboardHeight}px`);
      measure(); // Publish before Capacitor's delayed Native resize, not after keyboardDidShow.
    }),
    keyboard.addListener('keyboardWillHide', () => {
      if (disposed) return;
      hiding = true;
      keyboardHeight = 0;
      root.style.setProperty('--native-keyboard-inset', '0px');
      measure();
      // The composer expands with dismissal. Navigation never changes visibility.
    }),
    keyboard.addListener('keyboardDidHide', () => { if (!disposed && hiding) { hiding = false; measure(); } }),
  ];
  return () => {
    disposed = true;
    view.removeEventListener('resize', measure);
    root.style.removeProperty('--native-layout-height');
    root.style.removeProperty('--native-visible-height');
    root.style.removeProperty('--native-keyboard-inset');
    for (const subscription of subscriptions) {
      void subscription.then(handle => handle.remove()).catch(() => console.warn('Native keyboard listener cleanup failed.'));
    }
  };
}
