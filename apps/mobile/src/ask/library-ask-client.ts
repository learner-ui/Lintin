import type { AIRun, AskAnswer } from '../../../../web/app/dashboard/ask/ask-types.ts';
import { validateAskResultResponse } from '../../../../packages/podcast-domain/src/api-response-validators.ts';

export type LibraryAskBridge = {
  answer(input: { requestID: string; question: string; capabilityID: string; confirmed: true }): Promise<{ requestID: string; resultJSON?: string; result?: unknown }>;
  cancel(input: { requestID: string }): Promise<void>;
  history(): Promise<{ itemsJSON?: string; items?: unknown }>;
  saved(input: { id?: string; question?: string }): Promise<{ resultJSON?: string | null; result?: unknown }>;
  share(input: { id: string }): Promise<void>;
};
export function createLibraryAskClient(bridge: LibraryAskBridge, requireDevice: () => void) {
  return {
    async share(id: string): Promise<void> { requireDevice(); await bridge.share({ id }); },
    async answer(question: string, capabilityID: string, signal: AbortSignal): Promise<AskAnswer> {
      requireDevice(); signal.throwIfAborted();
      const requestID=crypto.randomUUID().toUpperCase();
      let cancelResult: Promise<Error | null> | null=null;
      const cancel=() => { cancelResult ??= bridge.cancel({ requestID }).then(() => null, () => new Error('无法确认停止问答，请重新打开页面。')); };
      signal.addEventListener('abort', cancel, { once: true });
      let result: AskAnswer | undefined;
      let failure: unknown;
      try {
        const response=await bridge.answer({ requestID, question, capabilityID, confirmed: true });
        signal.throwIfAborted();
        if (response.requestID !== requestID) throw new Error('问答请求身份不一致。');
        const rawPayload='result' in response && response.result !== undefined ? response.result : JSON.parse(response.resultJSON ?? 'null');
        result=validateAskResultResponse<AskAnswer>(rawPayload, 'LibraryAsk.native');
        if (result.question !== question) throw new Error('回答与当前问题不一致。');
      } catch (error) {
        failure=error;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
      const cancellationError=await cancelResult;
      if (cancellationError) throw cancellationError;
      if (failure) throw failure;
      if (!result) throw new Error('问答未完成。');
      return result;
    },
    async history(signal: AbortSignal): Promise<AIRun[]> {
      requireDevice(); signal.throwIfAborted();
      const response=await bridge.history(); signal.throwIfAborted();
      const value: unknown='items' in response && response.items !== undefined ? response.items : JSON.parse(response.itemsJSON ?? 'null');
      if (!Array.isArray(value) || value.some(item => !item || typeof item.id !== 'string' || item.task !== 'ask' || item.status !== 'SUCCEEDED'
          || typeof item.question !== 'string' || typeof item.started_at !== 'string' || !Number.isFinite(Date.parse(item.started_at)))) throw new Error('本机问答历史格式无效。');
      return value;
    },
    async saved(input: { id?: string; question?: string }, signal: AbortSignal): Promise<AskAnswer | null> {
      requireDevice(); signal.throwIfAborted();
      const response=await bridge.saved(input); signal.throwIfAborted();
      if (('result' in response && response.result === null) || (!('result' in response) && response.resultJSON === null)) return null;
      const rawSaved='result' in response && response.result !== undefined ? response.result : JSON.parse(response.resultJSON ?? 'null');
      const result=validateAskResultResponse<AskAnswer>(rawSaved, 'LibraryAsk.saved');
      if ((input.question && result.question !== input.question) || (input.id && result.ai?.run_id !== input.id)) throw new Error('已保存回答身份不一致。');
      return result;
    },
  };
}
