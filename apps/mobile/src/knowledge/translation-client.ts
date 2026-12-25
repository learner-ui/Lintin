import type { EpisodeTranslationRun } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';
import {
  validateEpisodeTranslationList,
  validateEpisodeTranslationResponse,
} from '../../../../packages/podcast-domain/src/api-response-validators.ts';

export type TranslationReply = { valueJSON?: string; value?: unknown };

export type TranslationBridge = {
  translations(input: { episodeID: number }): Promise<TranslationReply>;
  translate(input: { episodeID: number; languageCode: string; capabilityID: string; requestID: string; confirmed: true }): Promise<TranslationReply>;
};

const LANGUAGES = new Set(['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko']);

function parse(reply: TranslationReply) {
  if ('value' in reply && reply.value !== undefined) return reply.value;
  try { return JSON.parse(reply.valueJSON ?? '') as unknown; } catch { throw new Error('翻译结果无效，请刷新。'); }
}

/** Device transport for the shared translation hook; every reply is checked against the Web contract. */
export function createTranslationClient(bridge: TranslationBridge, requireDevice: () => void) {
  return {
    async list(episodeID: number, signal?: AbortSignal): Promise<EpisodeTranslationRun[]> {
      requireDevice(); signal?.throwIfAborted();
      const reply = await bridge.translations({ episodeID });
      signal?.throwIfAborted();
      const items = validateEpisodeTranslationList<EpisodeTranslationRun>(parse(reply));
      const codes = items.map(item => item.language_code);
      if (codes.some(code => !LANGUAGES.has(code)) || new Set(codes).size !== codes.length) throw new Error('翻译结果无效，请刷新。');
      return items;
    },
    async translate(episodeID: number, languageCode: string, capabilityID: string, signal: AbortSignal): Promise<EpisodeTranslationRun> {
      requireDevice(); signal.throwIfAborted();
      if (!LANGUAGES.has(languageCode) || !capabilityID) throw new Error('不支持的翻译请求。');
      const reply = await bridge.translate({ episodeID, languageCode, capabilityID, requestID: crypto.randomUUID(), confirmed: true });
      // The run is already audited on the device; a late reply is dropped by the caller, not re-sent.
      signal.throwIfAborted();
      const run = validateEpisodeTranslationResponse<EpisodeTranslationRun>(parse(reply));
      if (run.language_code !== languageCode) throw new Error('翻译结果与所选语言不一致，请刷新。');
      // Native returns the audited terminal state even when the provider fails.
      // Throw so the shared hook reconciles it instead of announcing completion.
      if (run.status !== 'SUCCEEDED' || !run.output || run.needs_retry) {
        throw new Error(run.error_message || (run.status === 'RUNNING'
          ? '翻译仍在处理中，请稍候；不会重复发送。'
          : '整集翻译未完成，请检查模型设置后重试。'));
      }
      return run;
    },
  };
}
