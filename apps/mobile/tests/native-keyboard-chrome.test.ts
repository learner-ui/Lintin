import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindNativeKeyboardChrome } from '../src/navigation/native-keyboard-chrome.ts';

function fakeKeyboard() {
  const listeners = new Map<string, (info?: { keyboardHeight: number }) => void>();
  let removed = 0;
  return {
    source: { addListener: (event: string, listener: (info?: { keyboardHeight: number }) => void) => { listeners.set(event, listener); return Promise.resolve({ remove: () => { removed += 1; } }); } },
    fire: (event: string, keyboardHeight = 346) => listeners.get(event)?.({ keyboardHeight }),
    removed: () => removed,
  };
}

function fakeRoot() {
  const properties = new Map<string, string>();
  const root = { dataset: {} as Record<string, string>, style: {
    setProperty: (name: string, value: string) => properties.set(name, value), removeProperty: (name: string) => properties.delete(name) } };
  return { root: root as unknown as HTMLElement, properties };
}

function fakeView(width: number, height: number) {
  let resize: (() => void) | null = null;
  const view = { innerWidth: width, innerHeight: height,
    getComputedStyle: () => ({ getPropertyValue: (name: string) => name === '--mobile-nav-height' ? '90px' : '48px' }),
    addEventListener: (_: string, listener: () => void) => { resize = listener; }, removeEventListener: () => { resize = null; } };
  return { view: view as unknown as Window, resizeTo: (w: number, h: number) => { view.innerWidth = w; view.innerHeight = h; resize?.(); }, bound: () => resize !== null };
}

test('pinch geometry cannot poison the keyboard-free navigation anchor', () => {
  const { root, properties } = fakeRoot();
  const screen = fakeView(390, 844);
  const viewport = { scale: 1 };
  Object.defineProperty(screen.view, 'visualViewport', { value: viewport });
  const dispose = bindNativeKeyboardChrome(root, fakeKeyboard().source, screen.view);
  viewport.scale = 0.5;
  screen.resizeTo(780, 1688);
  assert.equal(properties.get('--native-layout-height'), '844px');
  viewport.scale = 1;
  screen.resizeTo(390, 844);
  assert.equal(properties.get('--native-layout-height'), '844px');
  dispose();
});

test('keyboard edges publish compositor geometry without hiding navigation or changing its reserved height', async () => {
  const { root, properties } = fakeRoot();
  const keyboard = fakeKeyboard();
  const dispose = bindNativeKeyboardChrome(root, keyboard.source, fakeView(440, 956).view);
  assert.equal(root.dataset.nativeKeyboard, undefined);
  keyboard.fire('keyboardWillShow');
  assert.equal(root.dataset.nativeKeyboard, undefined);
  assert.equal(properties.get('--native-keyboard-inset'), '346px');
  assert.equal(properties.has('--mobile-nav-height'), false);
  assert.equal(properties.has('--compact-player-height'), false);
  keyboard.fire('keyboardWillHide');
  assert.equal(properties.get('--native-keyboard-inset'), '0px');
  keyboard.fire('keyboardDidHide');
  assert.equal(root.dataset.nativeKeyboard, undefined);
  keyboard.fire('keyboardWillShow');
  dispose();
  assert.equal(root.dataset.nativeKeyboard, undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(keyboard.removed(), 3);
});

test('the keyboard-free layout height survives the keyboard shortening the WebView; rotation starts over', () => {
  const { root, properties } = fakeRoot();
  const screen = fakeView(440, 956);
  const dispose = bindNativeKeyboardChrome(root, fakeKeyboard().source, screen.view);
  assert.equal(properties.get('--native-layout-height'), '956px');
  screen.resizeTo(440, 570);          // Native resize: the WebView ends at the keyboard
  assert.equal(properties.get('--native-layout-height'), '956px');
  screen.resizeTo(956, 440);          // rotation
  assert.equal(properties.get('--native-layout-height'), '440px');
  dispose();
  assert.equal(properties.has('--native-layout-height'), false);
  assert.equal(screen.bound(), false);
});

test('with the keyboard up, search, import and upload keep their keyboard-free layout height', () => {
  const css = readFileSync(new URL('../src/navigation/native-viewport.css', import.meta.url), 'utf8');
  for (const selector of ['body:has(.add-page) .main-stage', '.add-content-workbench.is-page.home-search-workbench', '.add-page {']) {
    assert.ok(css.includes(`:root ${selector}`), selector);
  }
  assert.ok(!/data-native-keyboard="open"\][^{]*\{[^}]*100dvh\)?;/.test(css.replace(/var\(--native-layout-height, 100dvh\)/g, '')));
});

test('with the keyboard up, fixed player and navigation leave the layout the way Safari leaves them under the keyboard', () => {
  const css = readFileSync(new URL('../src/navigation/native-viewport.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /data-native-keyboard|visibility:\s*hidden|--mobile-nav-height:\s*0px|--compact-player-height:\s*0px/);
  assert.match(css, /\.mobile-nav \{ top: var\(--native-layout-height, 100dvh\); \}/);
  assert.match(css, /translate: 0 -100%/);
  assert.doesNotMatch(css, /var\(--native-layout-height, 100dvh\) - 100dvh/);
  assert.match(css, /--app-safe-bottom: var\(--native-safe-bottom, env\(safe-area-inset-bottom, 0px\)\)/);
});

 test('will-show publishes the final visible height before native resize; dismissal and refocus do not race', () => {
  const { root, properties } = fakeRoot();
  const keyboard = fakeKeyboard(); const screen = fakeView(440, 956);
  const dispose = bindNativeKeyboardChrome(root, keyboard.source, screen.view);
  keyboard.fire('keyboardWillShow', 346);
  assert.equal(properties.get('--native-visible-height'), '610px');
  screen.resizeTo(440, 610);
  assert.equal(properties.get('--native-visible-height'), '610px', 'native resize must not subtract twice');
  keyboard.fire('keyboardWillHide');
  assert.equal(properties.get('--native-visible-height'), '956px');
  keyboard.fire('keyboardWillShow', 346);
  keyboard.fire('keyboardDidHide');
  assert.equal(root.dataset.nativeKeyboard, undefined, 'keyboard events never toggle navigation visibility');
  assert.equal(properties.get('--native-visible-height'), '610px');
  dispose(); keyboard.fire('keyboardWillShow');
  assert.equal(root.dataset.nativeKeyboard, undefined, 'late bridge events after unmount are ignored');
});
