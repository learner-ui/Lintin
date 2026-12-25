import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

// Local assets only: https://capacitorjs.com/docs/config
const config: CapacitorConfig = {
  appId: 'app.wind4557.anteater5891',
  appName: 'Lintin',
  webDir: 'dist',
  ios: { zoomEnabled: true },
  // Native viewport + current Web theme, including the area behind system keyboard chrome.
  plugins: { Keyboard: { resize: KeyboardResize.Native, autoBackdropColor: 'dom' } },
};

export default config;
