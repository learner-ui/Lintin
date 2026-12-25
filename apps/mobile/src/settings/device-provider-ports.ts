import {
  validateAIProviderSettingsList,
  validateAIProviderSettingsResponse,
  validateASRProviderSettingsList,
  validateASRProviderSettingsResponse,
} from '../../../../packages/podcast-domain/src/api-response-validators';
import type { ASRCredential, ASRProfile } from '../../../../web/lib/asr-types';
import type { AIProviderKey } from '../../../../web/app/dashboard/settings/ai-key-pool';
import type { ASRProbeResult, ASRProviderPorts, ASRRun } from '../../../../web/app/dashboard/settings/asr-provider-settings-surface';
import {
  localCPAProvider,
  type AIProvider,
  type LLMProviderPorts,
} from '../../../../web/app/dashboard/settings/llm-provider-settings-surface';
import { activeCloudScope, cloudApi } from '../cloud/cloud-client';
import { invalidateCloudAIProviders, invalidateCloudASRProfiles } from '../cloud/cloud-provider-config';

const PROVIDER_CACHE_FRESH_MS = 60_000;
let cachedLLMProviders: { scope: string; items: AIProvider[]; loadedAt: number } | null = null;
let cachedASRProfiles: { scope: string; items: ASRProfile[]; loadedAt: number } | null = null;

function invalidateLLMProvidersCache(): void {
  cachedLLMProviders = null;
  invalidateCloudAIProviders();
}

function invalidateASRProfilesCache(): void {
  cachedASRProfiles = null;
  invalidateCloudASRProfiles();
}

export const cloudLLMProviderPorts: LLMProviderPorts = {
  list: async signal => {
    const scope = activeCloudScope() ?? 'local';
    if (cachedLLMProviders && cachedLLMProviders.scope === scope && Date.now() - cachedLLMProviders.loadedAt < PROVIDER_CACHE_FRESH_MS) {
      return cachedLLMProviders.items;
    }
    const items = validateAIProviderSettingsList<AIProvider>(await cloudApi('/api/ai/providers', { signal }));
    cachedLLMProviders = { scope, items, loadedAt: Date.now() };
    return items;
  },
  save: async (ai, options) => {
    const saved = validateAIProviderSettingsResponse<AIProvider>(
      await cloudApi(ai.id ? `/api/ai/providers/${ai.id}` : '/api/ai/providers', {
        method: ai.id ? 'PUT' : 'POST',
        body: {
          provider_name: ai.provider_name,
          base_url: ai.base_url,
          api_mode: ai.api_mode,
          model: ai.model,
          reasoning_effort: ai.reasoning_effort,
          enabled: options.clearKey ? false : options.enable ?? ai.enabled,
          api_key: options.apiKey,
          clear_api_key: options.clearKey,
          is_active: false,
        },
      }),
    );
    invalidateLLMProvidersCache();
    return saved;
  },
  activate: async saved => {
    const activated = validateAIProviderSettingsResponse<AIProvider>(
      await cloudApi(`/api/ai/providers/${saved.id}/activate`, { method: 'POST' }),
    );
    invalidateLLMProvidersCache();
    return activated;
  },
  previewModels: async (ai, apiKey) => {
    const result = await cloudApi<{ models: string[] }>('/api/ai/models/preview', {
      method: 'POST',
      body: { provider_id: ai.id, base_url: ai.base_url, api_key: apiKey },
    });
    return result.models;
  },
  test: async saved => {
    const result = await cloudApi<{ message: string }>(`/api/ai/test?provider_id=${saved.id}`, { method: 'POST' });
    return result.message;
  },
  remove: async saved => {
    await cloudApi(`/api/ai/providers/${saved.id}`, { method: 'DELETE' });
    invalidateLLMProvidersCache();
  },
  keyStorageNote: ['密钥保存在云端服务器，不会回传客户端', 'Keys are stored on the server and never returned to the client'],
  localPreset: localCPAProvider,
  localPresetLabel: ['CPA / CLIProxyAPI 预设', 'CPA / CLIProxyAPI Preset'],
  keyPool: {
    list: (providerId, signal) => cloudApi<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys`, { signal }),
    add: async (providerId, label, apiKey) => {
      const keys = await cloudApi<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys`, {
        method: 'POST',
        body: { label, api_key: apiKey },
      });
      invalidateLLMProvidersCache();
      return keys;
    },
    setEnabled: async (providerId, keyId, enabled) => {
      const keys = await cloudApi<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys/${keyId}`, {
        method: 'PUT',
        body: { enabled },
      });
      invalidateLLMProvidersCache();
      return keys;
    },
    remove: async (providerId, keyId) => {
      const keys = await cloudApi<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys/${keyId}`, {
        method: 'DELETE',
      });
      invalidateLLMProvidersCache();
      return keys;
    },
  },
};

export const cloudASRProviderPorts: ASRProviderPorts = {
  list: async () => {
    const scope = activeCloudScope() ?? 'local';
    if (cachedASRProfiles && cachedASRProfiles.scope === scope && Date.now() - cachedASRProfiles.loadedAt < PROVIDER_CACHE_FRESH_MS) {
      return cachedASRProfiles.items;
    }
    const items = validateASRProviderSettingsList<ASRProfile>(await cloudApi('/api/asr/providers'));
    cachedASRProfiles = { scope, items, loadedAt: Date.now() };
    return items;
  },
  runs: profileId => cloudApi<ASRRun[]>(`/api/asr/providers/${profileId}/verification-runs`),
  save: async (profile, draft) => {
    const saved = validateASRProviderSettingsResponse<ASRProfile>(
      await cloudApi(`/api/asr/providers/${profile.id}`, {
        method: 'PUT',
        body: {
          display_name: draft.display_name,
          base_url: draft.base_url,
          selected_model: draft.selected_model,
          enabled: draft.enabled,
          active_for_tasks: draft.episodeProcessing ? ['episode_processing'] : [],
        },
      }),
    );
    invalidateASRProfilesCache();
    return saved;
  },
  probe: profile => cloudApi<ASRProbeResult>(`/api/asr/providers/${profile.id}/probe`, { method: 'POST' }),
  addCredential: async (profile, input) => {
    const added = await cloudApi<ASRCredential>(`/api/asr/providers/${profile.id}/credentials`, {
      method: 'POST',
      body: {
        label: input.label,
        ...(input.apiKey === undefined
          ? {
              access_key_id: input.accessKeyId,
              access_key_secret: input.accessKeySecret,
              app_key: input.appKey,
              oss_bucket: input.ossBucket,
            }
          : { api_key: input.apiKey }),
        enabled: true,
      },
    });
    invalidateASRProfilesCache();
    return added;
  },
  setCredentialEnabled: async (profile, credential, enabled) => {
    const updated = await cloudApi<ASRCredential>(
      `/api/asr/providers/${profile.id}/credentials/${credential.id}`,
      { method: 'PUT', body: { label: credential.label, enabled } },
    );
    invalidateASRProfilesCache();
    return updated;
  },
  removeCredential: async (profile, credential) => {
    await cloudApi<void>(
      `/api/asr/providers/${profile.id}/credentials/${credential.id}`,
      { method: 'DELETE' },
    );
    invalidateASRProfilesCache();
  },
  paidVerification: async (profile, confirmationId) => {
    const run = await cloudApi<ASRRun>(
      `/api/asr/providers/${profile.id}/paid-verification`,
      { method: 'POST', body: { confirm_paid: true, confirmation_id: confirmationId } },
    );
    invalidateASRProfilesCache();
    return run;
  },
  canToggleCredentials: true,
  canRunPaidVerification: true,
  credentialNote: [
    '同一供应商可保存多个 Key。只显示标签与健康状态，密钥保存后不回传。',
    'Store multiple keys per provider. Only labels and health are shown; keys stay on the server.',
  ],
  keyPlaceholder: ['仅在保存时发送到云端服务器', 'Sent to the server only when saved'],
};
