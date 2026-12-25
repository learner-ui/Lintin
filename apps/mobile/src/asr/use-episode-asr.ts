import { useCallback, useEffect, useRef, useState } from 'react';
import { activeCloudScope } from '../cloud/cloud-client';
import {
  fetchCloudEpisodeDetail,
  invalidateCloudEpisodeDetail,
  peekCloudEpisodeDetail,
  readCloudEpisodeAccess,
  readCloudSavedHighlights,
  type CloudHighlightItem,
} from '../cloud/cloud-episode-detail';
import type { EpisodeAccess } from '../cloud/cloud-library-mappers';
import {
  MAX_ASR_SNAPSHOT_ENTRIES,
  readASRSnapshot,
  writeASRSnapshot,
  type CachedEpisodeASRSnapshot,
} from '../episodes/episode-ram-caches';
import type { EpisodeMetadata } from '../library/episode-reader';
import { deriveEpisodeMetadataFromDetail, readDeviceEpisode } from '../library/native-library';
import type { ASREpisodeState } from './asr-contract';
import { deriveASREpisodeStateFromDetail, nativeASR } from './native-asr';

export { MAX_ASR_SNAPSHOT_ENTRIES };

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

function snapshotKey(scope: string, episodeID: number): string {
  return `${scope}:${episodeID}`;
}

function hydrateInitialASRSnapshot(scope: string, episodeID: number): Omit<CachedEpisodeASRSnapshot, 'scope'> | null {
  const ramHit = readASRSnapshot(scope, episodeID);
  if (ramHit && ramHit.episode && ramHit.state) {
    return ramHit;
  }
  const detail = peekCloudEpisodeDetail(episodeID);
  if (detail) {
    const episode = ramHit?.episode ?? deriveEpisodeMetadataFromDetail(episodeID, detail);
    const state = ramHit?.state ?? deriveASREpisodeStateFromDetail(detail, episodeID);
    const access = ramHit?.access ?? readCloudEpisodeAccess(detail);
    const savedHighlights = ramHit?.savedHighlights?.length
      ? ramHit.savedHighlights
      : readCloudSavedHighlights(detail);
    const hydrated = { episode, state, access, savedHighlights };
    writeASRSnapshot(scope, episodeID, hydrated);
    return hydrated;
  }
  return ramHit;
}

export function useEpisodeASR(episodeID: number) {
  const currentScope = activeCloudScope() ?? 'local';
  const initialSnapshot = hydrateInitialASRSnapshot(currentScope, episodeID);
  const [episode, setEpisodeState] = useState<EpisodeMetadata | null>(() => initialSnapshot?.episode ?? null);
  const [metadataError, setMetadataError] = useState('');
  const [state, setState] = useState<ASREpisodeState | null>(() => initialSnapshot?.state ?? null);
  const [stateError, setStateError] = useState('');
  const [access, setAccess] = useState<EpisodeAccess | null>(() => initialSnapshot?.access ?? null);
  const [savedHighlights, setSavedHighlightsState] = useState<CloudHighlightItem[]>(() => initialSnapshot?.savedHighlights ?? []);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const mounted = useRef(true);
  const generation = useRef(0);
  const activeKeyRef = useRef(snapshotKey(currentScope, episodeID));

  const setEpisode: React.Dispatch<React.SetStateAction<EpisodeMetadata | null>> = useCallback(updater => {
    setEpisodeState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      const scope = activeCloudScope() ?? 'local';
      if (next && next.id === episodeID) {
        writeASRSnapshot(scope, episodeID, { episode: next });
      }
      return next;
    });
  }, [episodeID]);

  const setSavedHighlights: React.Dispatch<React.SetStateAction<CloudHighlightItem[]>> = useCallback(updater => {
    setSavedHighlightsState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      const scope = activeCloudScope() ?? 'local';
      writeASRSnapshot(scope, episodeID, { savedHighlights: next });
      return next;
    });
  }, [episodeID]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const scope = activeCloudScope() ?? 'local';
    const nextKey = snapshotKey(scope, episodeID);
    const token = ++generation.current;
    const controller = new AbortController();

    if (activeKeyRef.current !== nextKey) {
      activeKeyRef.current = nextKey;
      const cached = hydrateInitialASRSnapshot(scope, episodeID);
      setEpisodeState(cached?.episode ?? null);
      setState(cached?.state ?? null);
      setAccess(cached?.access ?? null);
      setSavedHighlightsState(cached?.savedHighlights ?? []);
    }
    setMetadataError('');
    setStateError('');
    setError('');

    void readDeviceEpisode(episodeID, controller.signal).then(loaded => {
      if (!controller.signal.aborted && mounted.current && token === generation.current) {
        writeASRSnapshot(scope, episodeID, { episode: loaded });
        setEpisodeState(loaded);
      }
    }).catch(reason => {
      if (!controller.signal.aborted && !isAbort(reason) && mounted.current && token === generation.current) {
        setMetadataError(reason instanceof Error ? reason.message : '无法读取云端节目。');
      }
    });

    void fetchCloudEpisodeDetail(episodeID, { signal: controller.signal }).then(detail => {
      if (!controller.signal.aborted && mounted.current && token === generation.current) {
        const nextAccess = readCloudEpisodeAccess(detail);
        const nextHighlights = readCloudSavedHighlights(detail);
        writeASRSnapshot(scope, episodeID, { access: nextAccess, savedHighlights: nextHighlights });
        setAccess(nextAccess);
        setSavedHighlightsState(nextHighlights);
      }
    }).catch(() => {});

    void nativeASR.state(episodeID, controller.signal).then(next => {
      if (!controller.signal.aborted && mounted.current && token === generation.current) {
        writeASRSnapshot(scope, episodeID, { state: next });
        setState(next);
        setStateError('');
      }
    }).catch(reason => {
      if (!controller.signal.aborted && !isAbort(reason) && mounted.current && token === generation.current) {
        setStateError(reason instanceof Error ? reason.message : '无法读取云端逐字稿状态，请重试。');
      }
    });

    return () => {
      controller.abort();
    };
  }, [episodeID, reload]);

  const refresh = useCallback((options?: { keepDetailCache?: boolean }) => {
    if (!options?.keepDetailCache) {
      invalidateCloudEpisodeDetail(episodeID);
    }
    setMetadataError('');
    setStateError('');
    setError('');
    setReload(value => value + 1);
  }, [episodeID]);

  return {
    episode,
    setEpisode,
    metadataError,
    state,
    stateError,
    access,
    savedHighlights,
    setSavedHighlights,
    busy: false,
    error,
    refresh,
  };
}
