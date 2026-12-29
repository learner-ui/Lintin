"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useEpisodeLivePlayback, usePlayerControl } from "../../components/PlayerProvider";
import { OfflineEpisodeScreen } from "./offline-episode-screen";
import { browserOffline, browserOfflineAudio } from "./browser-offline-store";

export function BrowserOfflineEpisode({ id }: { id: number }) {
  const player = usePlayerControl(), livePlayback = useEpisodeLivePlayback(id), router = useRouter();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [id]);
  return <OfflineEpisodeScreen key={id} id={id} port={browserOffline} currentTime={livePlayback?.position ?? 0}
    playing={player.current?.id === id && player.playing} pause={player.togglePlay}
    play={async (copy, seconds) => {
      pending.current?.abort();
      const request = new AbortController(); pending.current = request;
      const url = await browserOfflineAudio(id, request.signal);
      if (request.signal.aborted) { URL.revokeObjectURL(url); return; }
      player.playOfflineEpisode({ id, title: copy.episode.title, podcastTitle: copy.episode.podcast_title,
        imageUrl: copy.episode.episode_image_url || copy.episode.podcast_image_url, durationSeconds: copy.episode.duration_seconds,
        media: { kind: "audio" } }, url, seconds);
    }} onDeleted={() => { if (player.current?.id === id && player.playing) player.togglePlay(); router.replace("/dashboard/episodes?view=downloads"); }} />;
}
