import { useEffect, useState } from 'react';
import { AskHistorySurface } from '../../../../web/app/dashboard/ask/ask-history-surface';
import type { AIRun } from '../../../../web/app/dashboard/ask/ask-types';
import { activeCloudScope } from '../cloud/cloud-client';
import { nativeLibraryAsk } from './native-library-ask';

let cachedAskHistory: { scope: string; runs: AIRun[] } | null = null;

function readCachedHistory(scope: string): AIRun[] | null {
  return cachedAskHistory && cachedAskHistory.scope === scope ? cachedAskHistory.runs : null;
}

export function DeviceAskHistory({ client = nativeLibraryAsk }: { client?: typeof nativeLibraryAsk }) {
  const isDefaultClient = client === nativeLibraryAsk;
  const currentScope = activeCloudScope() ?? 'local';
  const initialRuns = isDefaultClient ? readCachedHistory(currentScope) : null;
  const [state, setState] = useState<{ runs: AIRun[]; loading: boolean; error: string }>(() => ({
    runs: initialRuns ?? [],
    loading: initialRuns === null,
    error: '',
  }));
  useEffect(() => {
    const scope = activeCloudScope() ?? 'local';
    const cached = isDefaultClient ? readCachedHistory(scope) : null;
    if (cached) {
      setState(previous => ({ runs: cached, loading: false, error: previous.error }));
    }
    const controller = new AbortController();
    void client.history(controller.signal).then(runs => {
      if (!controller.signal.aborted) {
        if (isDefaultClient) cachedAskHistory = { scope, runs };
        setState({ runs, loading: false, error: '' });
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        setState(previous => ({
          runs: cached ?? previous.runs,
          loading: false,
          error: error instanceof Error ? error.message : '无法读取云端问答历史。',
        }));
      }
    });
    return () => controller.abort();
  }, [client, isDefaultClient]);
  return <AskHistorySurface {...state} />;
}
