import { useEffect, useRef, useState } from 'react';
import type { ClipSummaryPort, ClipSummaryState } from '../../../../web/app/dashboard/clips/[id]/clip-summary-contract';
import { startMobileVisibilityAwarePoll } from '../episodes/cloud-episode-processing-store';
import type { KnowledgeModel } from '../knowledge/knowledge-client';
import { nativeKnowledge } from '../knowledge/native-knowledge';
import { nativeClips } from './native-clips';

type Provider = { provider_name: string; model: string; capabilityID: string };

/** Same contract as Web `useClipSummary`: only confirm() submits; reads and recovery never generate. */
export function useDeviceClipSummary(clipId: string, models: (signal: AbortSignal) => Promise<KnowledgeModel[]> = nativeKnowledge.models,
                                     client = nativeClips): ClipSummaryPort {
  const [state, setState] = useState<ClipSummaryState | null>(null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [error, setError] = useState('');
  const [operationError, setOperationError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const statusRequest = useRef<AbortController | null>(null);
  const pending = useRef(false), preparingRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    return () => controller.abort();
  }, [clipId]);
  useEffect(() => {
    const controller = new AbortController();
    statusRequest.current = controller;
    const stopPoll = startMobileVisibilityAwarePoll({
      aborted: () => controller.signal.aborted,
      step: async stepSignal => {
        if (controller.signal.aborted || stepSignal.aborted) return false;
        try {
          const next = await client.summaryState(clipId, stepSignal);
          if (controller.signal.aborted || stepSignal.aborted) return false;
          setState(next);
          setError('');
          return next.status === 'RUNNING';
        } catch (reason) {
          if (controller.signal.aborted) return false;
          if (stepSignal.aborted || (reason instanceof DOMException && reason.name === 'AbortError')) return true;
          setError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      },
    });
    return () => {
      controller.abort();
      stopPoll();
    };
  }, [clipId, client, revision]);

  async function prepare() {
    if (pending.current || preparingRef.current || !state || state.status === 'RUNNING' || state.status === 'SUCCEEDED') return;
    const signal = lifetime.current?.signal ?? new AbortController().signal;
    preparingRef.current = true; setPreparing(true); setError(''); setOperationError('');
    try {
      // Registration keeps one active model; its name and destination are shown before confirmation.
      const selected = (await models(signal))[0];
      if (signal.aborted) return;
      if (!selected) throw new Error('NO_ACTIVE_PROVIDER');
      setProvider({ provider_name: selected.providerName, model: selected.model, capabilityID: selected.capabilityID });
    } catch (reason) { if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { preparingRef.current = false; if (!signal.aborted) setPreparing(false); }
  }
  function confirm() {
    if (!provider || pending.current) return;
    const signal = lifetime.current?.signal;
    statusRequest.current?.abort();
    pending.current = true; setError(''); setOperationError(''); setState({ status: 'RUNNING', summary: null });
    void client.generateSummary(clipId, provider.capabilityID, signal).then(next => {
      if (!signal?.aborted) { setState(next); if (next.status === 'RUNNING') setRevision(value => value + 1); }
    }).catch(reason => {
      // A lost reply can still have succeeded natively. Reconcile by reading state only.
      if (!signal?.aborted) { setOperationError(reason instanceof Error ? reason.message : String(reason)); setRevision(value => value + 1); }
    }).finally(() => { pending.current = false; });
  }
  return { state, error, operationError, provider, preparing, prepare, confirm, cancel: () => setProvider(null),
    retryRead: () => setRevision(value => value + 1) };
}
