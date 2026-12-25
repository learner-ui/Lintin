export type ASRProviderKind = "elevenlabs" | "deepinfra" | "assemblyai" | "tingwu" | "local";

export type ASRCredential = {
  id: number;
  profile_id: number;
  label: string;
  enabled: boolean;
  cooldown_until: string | null;
  last_error_category: string | null;
  last_request_outcome: string | null;
  last_success_at: string | null;
  last_selected_at: string | null;
  has_api_key: boolean;
  ready: boolean;
};

export type ASRProfile = {
  id: number;
  provider_type: ASRProviderKind;
  display_name: string;
  base_url: string;
  selected_model: string;
  enabled: boolean;
  adapter_status: "available" | "planned";
  capabilities: string[];
  active_for_tasks: string[];
  last_probe_at: string | null;
  last_probe_status: string | null;
  last_probe_message: string | null;
  builtin: boolean;
  credentials: ASRCredential[];
  ready_credential_count: number;
};
