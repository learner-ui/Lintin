import type { ClipReviewItem, PlayerEpisode } from "./player-types.ts";

export type SystemMediaSnapshot = {
  episode: PlayerEpisode | null;
  clip: ClipReviewItem | null;
  episodePlaying: boolean;
  clipPlaying: boolean;
  episodePending?: boolean;
  clipPending?: boolean;
};

/** Keep the displayed cover URL; dimensions and MIME type are optional, never guessed.
 * https://developer.mozilla.org/en-US/docs/Web/API/MediaMetadata/artwork */
export function systemArtwork(imageUrl: string | null | undefined, baseUrl: string): MediaImage[] {
  if (!imageUrl?.trim()) return [];
  try {
    const url = new URL(imageUrl, baseUrl);
    if (url.username || url.password) return [];
    if (url.protocol === "http:" || url.protocol === "https:"
      || (url.protocol === "blob:" && url.origin === new URL(baseUrl).origin)) return [{ src: url.href }];
  } catch { /* An invalid cover must not prevent the audio from playing. */ }
  return [];
}

/** Publishes metadata/state. Existing audio/YouTube owners retain playback controls. */
export function createSystemMediaMetadata(
  session: Pick<MediaSession, "metadata"> & Partial<Pick<MediaSession, "playbackState">>,
  makeMetadata: (init: MediaMetadataInit) => MediaMetadata,
  baseUrl: string,
) {
  let previous: SystemMediaSnapshot = { episode: null, clip: null, episodePlaying: false, clipPlaying: false };
  let owner: "episode" | "clip" = "episode";
  let signature = "";
  let published: MediaMetadata | null = null;

  function playbackState(state: MediaSessionPlaybackState) {
    if (!("playbackState" in session)) return;
    try { session.playbackState = state; }
    catch { /* Optional system integration must not block metadata or playback. */ }
  }

  function clear() {
    if (published && session.metadata === published) {
      session.metadata = null;
      playbackState("none");
    }
    signature = ""; published = null;
    previous = { episode: null, clip: null, episodePlaying: false, clipPlaying: false };
    owner = "episode";
  }

  function update(next: SystemMediaSnapshot) {
    // Retain the last selected owner on pause. An old, paused clip review can
    // stay open while a different episode plays; it must not reclaim the cover.
    if (next.episode && next.episode.id !== previous.episode?.id) owner = "episode";
    if (next.clip && next.clip.id !== previous.clip?.id) owner = "clip";
    if (next.episodePlaying && !previous.episodePlaying) owner = "episode";
    if (next.clipPlaying && !previous.clipPlaying) owner = "clip";
    if (!next.clip) owner = "episode";
    if (!next.episode && next.clip) owner = "clip";
    previous = next;
    const item = owner === "clip" ? next.clip : next.episode;
    if (!item) { clear(); return; }
    const playing = owner === "clip" ? next.clipPlaying : next.episodePlaying;
    const pending = owner === "clip" ? next.clipPending : next.episodePending;
    const state: MediaSessionPlaybackState = playing ? "playing" : pending ? "none" : "paused";
    // Opening/restoring a paused history card is not a request to take over the
    // device's Now Playing owner from another installed web app.
    if (!published && !playing) return;
    const init: MediaMetadataInit = {
      title: item.title,
      artist: item.podcastTitle,
      artwork: systemArtwork(item.imageUrl, baseUrl),
    };
    const nextSignature = JSON.stringify([owner, item.id, init]);
    if (signature === nextSignature && session.metadata === published) {
      playbackState(state);
      return;
    }
    // Publish synchronously: no artwork fetch from a previous episode can race
    // a newer selection. The browser fetches the current artwork resource.
    try {
      const metadata = makeMetadata(init);
      session.metadata = metadata;
      published = metadata;
      signature = nextSignature;
      playbackState(state);
    } catch (error) {
      clear();
      throw error;
    }
  }
  return { update, clear };
}
