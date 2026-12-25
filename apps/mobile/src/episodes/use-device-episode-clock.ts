import { useState } from 'react';
import { useLocation } from 'react-router';
import type { NativePlayerState } from '../player/player-contract';

/** Display cursor only. Reading a deep link never sends a Native media command. */
export function useDeviceEpisodeClock(episodeID: number, savedPosition: number | undefined, player: NativePlayerState) {
  const { search } = useLocation();
  const raw = new URLSearchParams(search).get('t');
  const parsed = raw === null ? Number.NaN : Number(raw);
  const requested = Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  const source = `${episodeID}:${requested}:${savedPosition}`;
  const [cursor, setCursor] = useState<{ source: string; seconds: number } | null>(null);
  const fallback = cursor?.source === source ? cursor.seconds : requested ?? savedPosition ?? 0;
  return {
    activeTime: player.episodeID === episodeID ? player.position : fallback,
    setFallbackTime: (seconds: number) => {
      if (Number.isFinite(seconds) && seconds >= 0) setCursor({ source, seconds });
    },
  };
}
