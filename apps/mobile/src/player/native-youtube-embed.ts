import { Capacitor, registerPlugin } from '@capacitor/core';
import { createLoopbackYouTube } from './youtube-embed-shim';

const embed = registerPlugin<{ url(): Promise<{ url: string }> }>('LintinYouTubeEmbed');

/** Must run before any shared `YouTubePlayerFrame` mounts: the frame skips YouTube's own script when `YT.Player` exists. */
export function installNativeYouTubeEmbed() {
  if (!Capacitor.isNativePlatform()) return;
  (window as unknown as { YT: unknown }).YT = createLoopbackYouTube(() => embed.url().then(result => result.url), window);
}
