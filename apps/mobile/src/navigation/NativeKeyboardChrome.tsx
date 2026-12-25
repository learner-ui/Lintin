import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { bindNativeKeyboardChrome } from './native-keyboard-chrome';

/** Publishes keyboard geometry; fixed player/navigation keep their screen position underneath the keyboard. */
export function NativeKeyboardChrome() {
  useEffect(() => Capacitor.isNativePlatform() ? bindNativeKeyboardChrome(document.documentElement, Keyboard, window) : undefined, []);
  return null;
}
