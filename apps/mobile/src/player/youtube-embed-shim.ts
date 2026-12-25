/** The device's stand-in for YouTube's `YT` namespace, used by the shared Web `YouTubePlayerFrame`.
 *
 * YouTube refuses embeds without an http(s) Referer (player errors 152/153) and WebKit sends none from the app's
 * `capacitor://` page, so the official IFrame API runs in a wrapper page on the device's loopback server
 * (`YouTubeEmbedPlugin.swift`). This stand-in puts that wrapper iframe where YouTube would put its own, relays
 * commands to it and republishes its events with the same `YT.Player` surface the shared component uses. */

type PlayerEvents = {
  onReady: (event: { target: LoopbackPlayer; data: number }) => void;
  onStateChange: (event: { target: LoopbackPlayer; data: number }) => void;
  onError: () => void;
  onAutoplayBlocked: () => void;
};
type PlayerOptions = { videoId: string; host?: string; playerVars?: Record<string, string | number>; events: PlayerEvents };
type WrapperMessage = { type?: unknown; data?: unknown; time?: unknown; duration?: unknown };

export const WRAPPER_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/youtube-player\.html$/;

interface LoopbackPlayer {
  destroy(): void;
  getCurrentTime(): number;
  getDuration(): number;
  pauseVideo(): void;
  playVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
}

export function createLoopbackYouTube(wrapperURL: () => Promise<string>, host: Pick<Window, 'addEventListener' | 'removeEventListener'> & { document: Document }) {
  class Player implements LoopbackPlayer {
    private readonly iframe: HTMLIFrameElement;
    private readonly events: PlayerEvents;
    private origin = '';
    private time = 0;
    private duration = 0;
    private destroyed = false;
    private readonly onMessage = (event: MessageEvent) => {
      if (this.destroyed || !this.origin || event.source !== this.iframe.contentWindow || event.origin !== this.origin) return;
      const message = event.data as WrapperMessage;
      if (!message || typeof message !== 'object') return;
      if (typeof message.time === 'number' && Number.isFinite(message.time) && message.time >= 0) this.time = message.time;
      if (typeof message.duration === 'number' && Number.isFinite(message.duration) && message.duration > 0) this.duration = message.duration;
      if (message.type === 'ready') this.events.onReady({ target: this, data: -1 });
      else if (message.type === 'state' && typeof message.data === 'number') this.events.onStateChange({ target: this, data: message.data });
      else if (message.type === 'error') this.events.onError();
      else if (message.type === 'autoplayBlocked') this.events.onAutoplayBlocked();
    };

    constructor(element: HTMLElement, options: PlayerOptions) {
      this.events = options.events;
      this.iframe = host.document.createElement('iframe');
      this.iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
      this.iframe.setAttribute('allowfullscreen', '');
      // YouTube replaces its target node with the player iframe.
      element.replaceWith(this.iframe);
      host.addEventListener('message', this.onMessage);
      const vars = { ...options.playerVars };
      delete vars.origin; // the wrapper page is the IFrame API's origin, not the app page
      wrapperURL().then(base => {
        if (this.destroyed) return;
        if (!WRAPPER_URL.test(base)) throw new Error('Unexpected YouTube wrapper address.');
        const url = new URL(base);
        url.searchParams.set('v', options.videoId);
        if (options.host) url.searchParams.set('host', options.host);
        url.searchParams.set('vars', JSON.stringify(vars));
        this.origin = url.origin;
        this.iframe.src = url.href;
      }).catch(() => { if (!this.destroyed) this.events.onError(); });
    }

    playVideo() { this.post({ cmd: 'play' }); }
    pauseVideo() { this.post({ cmd: 'pause' }); }
    seekTo(seconds: number) {
      if (!Number.isFinite(seconds)) return;
      this.time = Math.max(0, seconds);
      this.post({ cmd: 'seek', seconds: this.time });
    }
    getCurrentTime() { return this.time; }
    getDuration() { return this.duration; }
    destroy() {
      this.destroyed = true;
      host.removeEventListener('message', this.onMessage);
      this.iframe.remove();
    }
    private post(command: { cmd: string; seconds?: number }) {
      if (!this.destroyed && this.origin) this.iframe.contentWindow?.postMessage(command, this.origin);
    }
  }
  return { Player, PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 } as const };
}
