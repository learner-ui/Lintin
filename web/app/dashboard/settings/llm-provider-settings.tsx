"use client";

import { api } from "../../../lib/api";
import {
  validateAIProviderSettingsList,
  validateAIProviderSettingsResponse,
} from "../../../lib/api-response-validators";
import type { AIProviderKey } from "./ai-key-pool";
import { localCPAProvider, LLMProviderSettingsSurface, type AIProvider, type LLMProviderPorts } from "./llm-provider-settings-surface";

export type { AIProvider } from "./llm-provider-settings-surface";

/** Web binding: same-origin `/api/ai/*`; keys stay behind the FastAPI Keychain boundary. */
function httpLLMProviderPorts(): LLMProviderPorts {
  return {
    list: (signal) => api<AIProvider[]>("/api/ai/providers", signal ? { signal } : undefined, validateAIProviderSettingsList),
    save: (ai, options) => api<AIProvider>(
      ai.id ? `/api/ai/providers/${ai.id}` : "/api/ai/providers",
      {
        method: ai.id ? "PUT" : "POST",
        body: JSON.stringify({
          provider_name: ai.provider_name,
          base_url: ai.base_url,
          api_mode: ai.api_mode,
          model: ai.model,
          reasoning_effort: ai.reasoning_effort,
          enabled: options.clearKey ? false : options.enable ?? ai.enabled,
          api_key: options.apiKey,
          clear_api_key: options.clearKey,
          is_active: false,
        }),
      },
      validateAIProviderSettingsResponse,
    ),
    activate: (saved) => api<AIProvider>(`/api/ai/providers/${saved.id}/activate`, { method: "POST" }, validateAIProviderSettingsResponse),
    previewModels: async (ai, apiKey) => (await api<{ models: string[] }>("/api/ai/models/preview", {
      method: "POST",
      body: JSON.stringify({ provider_id: ai.id, base_url: ai.base_url, api_key: apiKey }),
    })).models,
    test: async (saved) => (await api<{ message: string }>(`/api/ai/test?provider_id=${saved.id}`, { method: "POST" })).message,
    remove: (saved) => api(`/api/ai/providers/${saved.id}`, { method: "DELETE" }),
    keyStorageNote: ["密钥保存在 macOS 钥匙串", "Keys are stored in macOS Keychain"],
    localPreset: localCPAProvider,
    localPresetLabel: ["本机 CPA / CLIProxyAPI", "Local CPA / CLIProxyAPI"],
    keyPool: {
      list: (providerId, signal) => api<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys`, signal ? { signal } : undefined),
      add: (providerId, label, apiKey) => api<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys`, {
        method: "POST",
        body: JSON.stringify({ label, api_key: apiKey }),
      }),
      setEnabled: (providerId, keyId, enabled) => api<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys/${keyId}`, {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      }),
      remove: (providerId, keyId) => api<AIProviderKey[]>(`/api/ai/providers/${providerId}/keys/${keyId}`, { method: "DELETE" }),
    },
  };
}

// Stateless transport: one module-level instance keeps the surface's list effect from re-running.
const httpPorts = httpLLMProviderPorts();

export function LLMProviderSettings() {
  return <LLMProviderSettingsSurface ports={httpPorts} />;
}
