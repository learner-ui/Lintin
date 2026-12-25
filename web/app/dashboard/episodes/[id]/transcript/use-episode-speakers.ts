import { useEffect, useState } from "react";
import { api } from "../../../../../lib/api";
import type { EpisodeSpeakerNames, SpeakerNames } from "./transcript-speakers";

const EMPTY_NAMES: SpeakerNames = {};

function validateSpeakerNames(value: unknown): EpisodeSpeakerNames {
  const result = value as EpisodeSpeakerNames | null;
  if (!result || !Number.isInteger(result.episode_id) || !result.speakers
    || typeof result.speakers !== "object" || Array.isArray(result.speakers)
    || Object.values(result.speakers).some((person) => !person
      || typeof person.display_name !== "string" || !person.display_name.trim())) {
    throw new Error("Invalid episode speaker names response");
  }
  return result;
}

export function useEpisodeSpeakers(
  episodeId: number,
  enabled: boolean,
  onError: (message: string) => void,
): SpeakerNames {
  const [result, setResult] = useState<EpisodeSpeakerNames | null>(null);
  const loadedEpisodeId = result?.episode_id;
  useEffect(() => {
    if (!enabled || loadedEpisodeId === episodeId) return;
    const controller = new AbortController();
    const frame = requestAnimationFrame(() => {
      void api<EpisodeSpeakerNames>(`/api/episodes/${episodeId}/speakers`,
        { signal: controller.signal }, validateSpeakerNames)
        .then((next) => {
          if (controller.signal.aborted) return;
          if (next.episode_id !== episodeId) throw new Error("Episode speaker names scope mismatch");
          setResult(next);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          // Keep the transcript and its original speaker IDs usable after a
          // read failure. Do not retry on every tab mount or call a provider.
          setResult({ episode_id: episodeId, speakers: {} });
          onError(error instanceof Error ? error.message : String(error));
        });
    });
    return () => { controller.abort(); cancelAnimationFrame(frame); };
  }, [enabled, episodeId, loadedEpisodeId, onError]);
  return result?.episode_id === episodeId ? result.speakers : EMPTY_NAMES;
}
