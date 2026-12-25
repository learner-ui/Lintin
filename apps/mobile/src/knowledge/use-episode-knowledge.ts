import { useCallback, useEffect, useRef, useState } from 'react';
import { activeCloudScope } from '../cloud/cloud-client';
import { invalidateCloudEpisodeDetail, peekCloudEpisodeDetail } from '../cloud/cloud-episode-detail';
import {
  MAX_KNOWLEDGE_ENTRIES,
  readCachedKnowledge,
  writeCachedKnowledge,
} from '../episodes/episode-ram-caches';
import type { KnowledgeDocument, KnowledgeState } from './knowledge-client';
import { deriveKnowledgeEntryFromDetail, nativeKnowledge } from './native-knowledge';

export { MAX_KNOWLEDGE_ENTRIES };

function knowledgeKey(scope: string, episodeID: number): string {
  return `${scope}:${episodeID}`;
}

function hydrateInitialKnowledge(
  scope: string,
  episodeID: number,
): { state: KnowledgeState; document: KnowledgeDocument | null } | null {
  const ramHit = readCachedKnowledge(scope, episodeID);
  if (ramHit) return ramHit;
  const detail = peekCloudEpisodeDetail(episodeID);
  if (!detail) return null;
  const derived = deriveKnowledgeEntryFromDetail(detail, episodeID);
  writeCachedKnowledge(scope, episodeID, derived.state, derived.document);
  return derived;
}

export function useEpisodeKnowledge(episodeID: number, sourceRevision: number | undefined) {
  const currentScope = activeCloudScope() ?? 'local';
  const effectiveRevision = sourceRevision ?? 0;
  const initialCached = hydrateInitialKnowledge(currentScope, episodeID);
  const [state, setState] = useState<KnowledgeState | null>(() => initialCached?.state ?? null);
  const [document, setDocument] = useState<KnowledgeDocument | null>(() => initialCached?.document ?? null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const activeKeyRef = useRef(knowledgeKey(currentScope, episodeID));

  useEffect(() => {
    const scope = activeCloudScope() ?? 'local';
    const nextKey = knowledgeKey(scope, episodeID);
    const controller = new AbortController();
    let active = true;

    if (activeKeyRef.current !== nextKey) {
      activeKeyRef.current = nextKey;
      const cached = hydrateInitialKnowledge(scope, episodeID);
      setState(cached?.state ?? null);
      setDocument(cached?.document ?? null);
    }
    setError('');

    void (async () => {
      try {
        const next = await nativeKnowledge.state(episodeID, controller.signal);
        if (!active || controller.signal.aborted) return;
        const doc = next.bundleID == null
          ? null
          : await nativeKnowledge.document(episodeID, next.bundleID, controller.signal);
        if (!active || controller.signal.aborted) return;
        writeCachedKnowledge(scope, episodeID, next, doc);
        setState(next);
        setDocument(doc);
      } catch (reason) {
        if (!active || controller.signal.aborted) return;
        if (reason instanceof DOMException && reason.name === 'AbortError') return;
        setError(reason instanceof Error ? reason.message : '无法读取云端 AI 内容。');
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [episodeID, effectiveRevision, reload]);

  const refresh = useCallback((options?: { keepDetailCache?: boolean }) => {
    if (!options?.keepDetailCache) {
      invalidateCloudEpisodeDetail(episodeID);
    }
    setError('');
    setReload(value => value + 1);
  }, [episodeID]);

  return { state, document, error, refresh };
}
