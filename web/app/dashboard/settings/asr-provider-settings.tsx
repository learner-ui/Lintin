"use client";

import { api } from "../../../lib/api";
import {
  validateASRProviderSettingsList,
  validateASRProviderSettingsResponse,
} from "../../../lib/api-response-validators";
import type { ASRCredential, ASRProfile } from "../../../lib/asr-types";
import { ASRProviderSettingsSurface, type ASRProbeResult, type ASRProviderPorts, type ASRRun } from "./asr-provider-settings-surface";

/** Web binding: same-origin `/api/asr/*`; credentials stay behind the FastAPI Keychain boundary. */
const httpPorts: ASRProviderPorts = {
  list: () => api<ASRProfile[]>("/api/asr/providers", undefined, validateASRProviderSettingsList),
  runs: (profileId) => api<ASRRun[]>(`/api/asr/providers/${profileId}/verification-runs`),
  save: (profile, draft) => api<ASRProfile>(
    `/api/asr/providers/${profile.id}`,
    {
      method: "PUT",
      body: JSON.stringify({
        display_name: draft.display_name,
        base_url: draft.base_url,
        selected_model: draft.selected_model,
        enabled: draft.enabled,
        active_for_tasks: draft.episodeProcessing ? ["episode_processing"] : [],
      }),
    },
    validateASRProviderSettingsResponse,
  ),
  probe: (profile) => api<ASRProbeResult>(`/api/asr/providers/${profile.id}/probe`, { method: "POST" }),
  addCredential: (profile, input) => api<ASRCredential>(`/api/asr/providers/${profile.id}/credentials`, {
    method: "POST",
    body: JSON.stringify({
      label: input.label,
      ...(input.apiKey === undefined ? {
        access_key_id: input.accessKeyId,
        access_key_secret: input.accessKeySecret,
        app_key: input.appKey,
        oss_bucket: input.ossBucket,
      } : { api_key: input.apiKey }),
      enabled: true,
    }),
  }),
  setCredentialEnabled: (profile, credential, enabled) => api<ASRCredential>(`/api/asr/providers/${profile.id}/credentials/${credential.id}`, {
    method: "PUT",
    body: JSON.stringify({ label: credential.label, enabled }),
  }),
  removeCredential: (profile, credential) => api<void>(`/api/asr/providers/${profile.id}/credentials/${credential.id}`, { method: "DELETE" }),
  paidVerification: (profile, confirmationId) => api<ASRRun>(`/api/asr/providers/${profile.id}/paid-verification`, {
    method: "POST",
    body: JSON.stringify({ confirm_paid: true, confirmation_id: confirmationId }),
  }),
  canToggleCredentials: true,
  canRunPaidVerification: true,
  credentialNote: ["同一供应商可保存多个 Key。只显示标签和健康状态，Key 本身存入 macOS 钥匙串且不会返回浏览器。", "Store multiple keys for one provider. Only labels and health are shown; key values stay in macOS Keychain and are never returned to the browser."],
  keyPlaceholder: ["只在保存时发送到本地后端", "Sent to the local backend only when saved"],
};

export function ASRProviderSettings() {
  return <ASRProviderSettingsSurface ports={httpPorts} />;
}
