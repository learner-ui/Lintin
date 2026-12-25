"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { LibrarySelect } from "../../../components/LibrarySelect";
import { useLanguage } from "../../../components/LanguageProvider";
import type { ASRCredential, ASRProfile } from "../../../lib/asr-types";
import { PaidASRVerificationDialog } from "./paid-asr-verification-dialog";

export type ASRRun = {
  id: string;
  attempt: number;
  status: string;
  created_at: string;
  finished_at: string | null;
  latency_ms: number | null;
  requested_language: string | null;
  detected_language: string | null;
  provider_request_id_hint: string | null;
  request_outcome: string | null;
  safe_to_failover: boolean | null;
  speaker_count: number | null;
  word_count: number | null;
  segment_count: number | null;
};

export type ASRProbeResult = {
  status: string;
  message: string;
  network_request_performed: false;
  audio_uploaded: false;
  paid_verification_required: boolean;
};

export type ProfileDraft = Pick<ASRProfile, "display_name" | "base_url" | "selected_model" | "enabled"> & {
  episodeProcessing: boolean;
};

function profileDraft(profile: ASRProfile): ProfileDraft {
  return {
    display_name: profile.display_name,
    base_url: profile.base_url,
    selected_model: profile.selected_model,
    enabled: profile.enabled,
    episodeProcessing: profile.active_for_tasks.includes("episode_processing"),
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export type ASRCredentialInput = { label: string; apiKey?: string; accessKeyId?: string; accessKeySecret?: string; appKey?: string; ossBucket?: string };

/** Transport for the shared ASR panel: Web binds `/api/asr/*`; iOS maps its Keychain profiles. A platform without a
 * capability disables the control rather than simulating it (v2 plan §13.2). */
export type ASRProviderPorts = {
  list: () => Promise<ASRProfile[]>;
  runs: (profileId: number) => Promise<ASRRun[]>;
  save: (profile: ASRProfile, draft: ProfileDraft) => Promise<ASRProfile>;
  probe: (profile: ASRProfile) => Promise<ASRProbeResult>;
  addCredential: (profile: ASRProfile, input: ASRCredentialInput) => Promise<unknown>;
  setCredentialEnabled: (profile: ASRProfile, credential: ASRCredential, enabled: boolean) => Promise<unknown>;
  removeCredential: (profile: ASRProfile, credential: ASRCredential) => Promise<unknown>;
  paidVerification: (profile: ASRProfile, confirmationId: string) => Promise<ASRRun>;
  canToggleCredentials: boolean;
  canRunPaidVerification: boolean;
  /** Where keys are kept and how many a service holds, shown above the credential list. */
  credentialNote: [string, string];
  keyPlaceholder: [string, string];
};

export function ASRProviderSettingsSurface({ ports }: { ports: ASRProviderPorts }) {
  const { locale, text } = useLanguage();
  const [profiles, setProfiles] = useState<ASRProfile[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [runs, setRuns] = useState<ASRRun[]>([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [credentialLabel, setCredentialLabel] = useState("");
  const [credentialKey, setCredentialKey] = useState("");
  const [credentialAccessKeyId, setCredentialAccessKeyId] = useState("");
  const [credentialAccessKeySecret, setCredentialAccessKeySecret] = useState("");
  const [credentialAppKey, setCredentialAppKey] = useState("");
  const [credentialOssBucket, setCredentialOssBucket] = useState("");
  const [verificationOpen, setVerificationOpen] = useState(false);
  const verificationConfirmationIdRef = useRef<string | null>(null);
  const verificationInFlightRef = useRef(false);

  const selected = profiles.find((profile) => profile.id === selectedId) || null;
  const isLocal = selected?.provider_type === "local";
  const isTingwu = selected?.provider_type === "tingwu";
  const adapterAvailable = selected?.adapter_status === "available";
  const assignmentReady = Boolean(draft?.enabled
    && adapterAvailable
    && (isLocal || (selected?.ready_credential_count ?? 0) > 0));

  async function refreshProfiles(preferredId?: number, options?: { preserveDraft?: boolean }) {
    const list = await ports.list();
    setProfiles(list);
    const next = list.find((profile) => profile.id === preferredId)
      || list.find((profile) => profile.id === selectedId)
      || list.find((profile) => profile.enabled)
      || list[0]
      || null;
    setSelectedId(next?.id ?? null);
    if (!options?.preserveDraft || next?.id !== selectedId || !draft) {
      setDraft(next ? profileDraft(next) : null);
    }
    return next;
  }

  async function refreshRuns(profileId: number) {
    const history = await ports.runs(profileId);
    setRuns(history);
  }

  useEffect(() => {
    ports.list()
      .then((list) => {
        setProfiles(list);
        const next = list.find((profile) => profile.enabled) || list[0] || null;
        setSelectedId(next?.id ?? null);
        setDraft(next ? profileDraft(next) : null);
      })
      .catch((error: Error) => setStatus(error.message))
      .finally(() => setLoading(false));
  }, [ports]);

  useEffect(() => {
    if (selectedId == null) return;
    ports.runs(selectedId)
      .then(setRuns)
      .catch((error) => setStatus(errorMessage(error, text("读取验证历史失败", "Could not load verification history"))));
  }, [ports, selectedId, text]);

  function chooseProfile(profile: ASRProfile) {
    setSelectedId(profile.id);
    setDraft(profileDraft(profile));
    setRuns([]);
    setCredentialLabel("");
    setCredentialKey("");
    setCredentialAccessKeyId("");
    setCredentialAccessKeySecret("");
    setCredentialAppKey("");
    setCredentialOssBucket("");
    setStatus("");
    setVerificationOpen(false);
    verificationConfirmationIdRef.current = null;
    verificationInFlightRef.current = false;
  }

  async function saveProfile(event?: FormEvent) {
    event?.preventDefault();
    if (!selected || !draft) return null;
    setBusy(true);
    setStatus("");
    try {
      const saved = await ports.save(selected, draft);
      await refreshProfiles(saved.id);
      setStatus(text("ASR 档案已保存。", "ASR profile saved."));
      return saved;
    } catch (error) {
      setStatus(errorMessage(error, text("保存失败", "Save failed")));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function probeProfile() {
    if (!selected) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await ports.probe(selected);
      await refreshProfiles(selected.id, { preserveDraft: true });
      setStatus(text(`配置检查：${result.message}`, `Configuration check: ${result.message}`));
    } catch (error) {
      setStatus(errorMessage(error, text("配置检查失败", "Configuration check failed")));
    } finally {
      setBusy(false);
    }
  }

  async function addCredential(event: FormEvent) {
    event.preventDefault();
    const tingwuReady = credentialAccessKeyId.trim()
      && credentialAccessKeySecret.trim()
      && credentialAppKey.trim()
      && credentialOssBucket.trim();
    if (!selected || !credentialLabel.trim() || (isTingwu ? !tingwuReady : !credentialKey.trim())) return;
    setBusy(true);
    setStatus("");
    try {
      await ports.addCredential(selected, isTingwu
        ? { label: credentialLabel.trim(), accessKeyId: credentialAccessKeyId, accessKeySecret: credentialAccessKeySecret,
          appKey: credentialAppKey, ossBucket: credentialOssBucket.trim() }
        : { label: credentialLabel.trim(), apiKey: credentialKey });
      setCredentialLabel("");
      setCredentialKey("");
      setCredentialAccessKeyId("");
      setCredentialAccessKeySecret("");
      setCredentialAppKey("");
      setCredentialOssBucket("");
      await refreshProfiles(selected.id, { preserveDraft: true });
      setStatus(isTingwu
        ? text("听悟凭据组已安全保存。", "Tingwu credential bundle saved securely.")
        : text("API Key 已安全保存。", "API key saved securely."));
    } catch (error) {
      setStatus(errorMessage(error, text("保存 ASR 凭据失败", "Could not save ASR credentials")));
    } finally {
      setBusy(false);
    }
  }

  async function setCredentialEnabled(credential: ASRCredential, enabled: boolean) {
    if (!selected) return;
    setBusy(true);
    setStatus("");
    try {
      await ports.setCredentialEnabled(selected, credential, enabled);
      await refreshProfiles(selected.id, { preserveDraft: true });
      setStatus(enabled ? text("Key 已启用。", "Key enabled.") : text("Key 已停用。", "Key disabled."));
    } catch (error) {
      setStatus(errorMessage(error, text("更新 Key 失败", "Could not update key")));
    } finally {
      setBusy(false);
    }
  }

  async function removeCredential(credential: ASRCredential) {
    if (!selected || !window.confirm(text(`删除“${credential.label}”及其钥匙串凭据？`, `Remove “${credential.label}” and its Keychain credential?`))) return;
    setBusy(true);
    setStatus("");
    try {
      await ports.removeCredential(selected, credential);
      await refreshProfiles(selected.id, { preserveDraft: true });
      setStatus(text("Key 已删除。", "Key removed."));
    } catch (error) {
      setStatus(errorMessage(error, text("删除 Key 失败", "Could not remove key")));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPaidVerification() {
    if (!selected || busy || verificationInFlightRef.current) return;
    verificationInFlightRef.current = true;
    setBusy(true);
    setStatus("");
    const confirmationId = verificationConfirmationIdRef.current || `settings-${crypto.randomUUID()}`;
    verificationConfirmationIdRef.current = confirmationId;
    try {
      const result = await ports.paidVerification(selected, confirmationId);
      setVerificationOpen(false);
      await Promise.all([refreshProfiles(selected.id, { preserveDraft: true }), refreshRuns(selected.id)]);
      setStatus(result.status === "SUCCEEDED"
        ? text("真实 ASR 验证成功。", "Real ASR verification succeeded.")
        : text(`验证已停止：${result.status}`, `Verification stopped: ${result.status}`));
    } catch (error) {
      setStatus(errorMessage(error, text("真实 ASR 验证失败", "Real ASR verification failed")));
    } finally {
      verificationInFlightRef.current = false;
      setBusy(false);
    }
  }

  function openPaidVerification() {
    verificationConfirmationIdRef.current = null;
    verificationInFlightRef.current = false;
    setVerificationOpen(true);
  }

  function cancelPaidVerification() {
    if (busy) return;
    setVerificationOpen(false);
    verificationConfirmationIdRef.current = null;
  }

  if (loading) return <div className="settings-panel asr-loading" role="status">{text("正在读取 ASR 档案…", "Loading ASR profiles…")}</div>;

  return (
    <div className="asr-provider-settings">
      <section className="settings-panel asr-provider-overview">
        <div className="asr-section-heading">
          <div><h2>{text("转录服务", "Transcription services")}</h2><p>{text("手动确认后才上传音频；配置检查不上传。", "Audio uploads require confirmation. Configuration checks never upload audio.")}</p></div>
        </div>
        <label className="developer-service-picker"><span>{text("转录服务", "Transcription service")}</span><LibrarySelect variant="settings" leadingIcon="sliders" className="developer-select" label={text("选择转录服务", "Choose transcription service")} value={String(selectedId ?? "")} disabled={busy} onChange={(value) => { const profile = profiles.find(item => String(item.id) === value); if (profile) chooseProfile(profile); }} options={profiles.map(profile => ({value:String(profile.id),label:`${profile.display_name}${profile.active_for_tasks.includes("episode_processing") ? text(" · 当前默认", " · Current default") : ""}`}))} /><small>{selected?.provider_type === "local" ? text("本地运行，无需密钥", "Runs locally, no key required") : text(`${selected?.ready_credential_count ?? 0} 个可用密钥`, `${selected?.ready_credential_count ?? 0} ready keys`)}</small></label>
      </section>

      {selected && draft ? <>
        <form className="settings-panel asr-profile-editor" onSubmit={(event) => void saveProfile(event)}>
          <div className="provider-edit-heading"><div><span className="eyebrow">{text("ASR 档案", "ASR profile")}</span><h3>{selected.display_name}</h3></div><div className="asr-profile-controls"><label className="enable-switch"><input type="checkbox" checked={draft.enabled} disabled={!adapterAvailable || busy} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked, episodeProcessing: event.target.checked ? draft.episodeProcessing : false })} /><span>{draft.enabled ? text("已启用", "Enabled") : text("未启用", "Disabled")}</span></label><label className="enable-switch asr-task-switch"><input type="checkbox" checked={draft.episodeProcessing} disabled={busy || (!draft.episodeProcessing && !assignmentReady)} onChange={(event) => setDraft({ ...draft, episodeProcessing: event.target.checked })} /><span>{text("用于单集处理", "Use for episode processing")}</span></label></div></div>
          <p className="asr-task-boundary">{text("用于下一次处理；保存或切换不会上传音频。", "This only chooses the ASR used by the next episode confirmation. Saving and switching never reads, downloads, or uploads episode audio.")}</p>
          {selected.adapter_status === "planned" ? <div className="asr-adapter-notice" role="note">{text("此适配器尚未实现。可以保留内置档案，但不能启用、验证或冒充可用。", "This adapter is not implemented yet. Its built-in profile can remain saved, but it cannot be enabled, verified, or presented as available.")}</div> : null}
          <div className="ai-form-grid asr-profile-grid">
            <label><span>{text("显示名称", "Display name")}</span><input value={draft.display_name} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} /></label>
            <label><span>{text("供应商类型", "Provider type")}</span><input value={selected.provider_type} disabled /></label>
            <label className="wide-field"><span>{text("接口地址", "API base URL")}</span><input value={draft.base_url} disabled={isTingwu} onChange={(event) => setDraft({ ...draft, base_url: event.target.value })} placeholder={isLocal ? "http://127.0.0.1:port" : "https://provider.example/v1"} /><small>{isTingwu ? text("听悟新 API 固定使用 cn-beijing 官方 endpoint。", "The Tingwu new API uses the fixed official cn-beijing endpoint.") : isLocal ? text("可留空使用当前本地适配器；未来的本地 HTTP adapter 可配置回环地址。", "Leave blank for the current local adapter; a future local HTTP adapter may use a loopback URL.") : text("远程服务必须使用 HTTPS，地址不能包含凭据、查询参数或 fragment。", "Remote services must use HTTPS. URLs cannot contain credentials, query parameters, or fragments.")}</small></label>
            <label><span>{text("转录模型", "Transcription model")}</span><input value={draft.selected_model} disabled={isTingwu} onChange={(event) => setDraft({ ...draft, selected_model: event.target.value })} placeholder={isLocal ? text("由本地适配器决定", "Selected by local adapter") : "model-name"} /></label>
            <details className="asr-capabilities developer-disclosure"><summary>{text("支持能力", "Capabilities")}</summary><div>{selected.capabilities.map((capability) => <small key={capability}>{capability.replaceAll("_", " ")}</small>)}</div></details>
          </div>
          <div className="ai-form-actions"><button type="submit" className="primary-button" disabled={busy}>{text("保存 ASR 档案", "Save ASR profile")}</button><button type="button" onClick={() => void probeProfile()} disabled={busy}>{text("检查已保存配置（零上传）", "Check saved configuration (zero upload)")}</button></div>
          {selected.last_probe_at ? <div className="asr-last-probe"><strong>{text("最近配置检查", "Last configuration check")}</strong><span>{selected.last_probe_status} · {new Date(selected.last_probe_at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}</span><small>{selected.last_probe_message}</small></div> : null}
        </form>

        {!isLocal ? <section className="settings-panel asr-credential-panel">
          <div className="asr-section-heading"><div><span className="eyebrow">{text("安全凭据", "Secure credentials")}</span><h2>{text("访问密钥", "Access keys")}</h2><p>{isTingwu ? text("每组听悟凭据包含 AccessKey ID、AccessKey Secret、AppKey 与北京地域私有 OSS Bucket。四项只在保存时发送到本地后端，并作为一个不可拆分的轮询单元存入 macOS 钥匙串。", "Each Tingwu bundle contains an AccessKey ID, AccessKey Secret, AppKey, and a private Beijing OSS bucket. All four are sent only when saved and kept as one atomic rotation unit in macOS Keychain.") : text(ports.credentialNote[0], ports.credentialNote[1])}</p></div></div>
          <div className="asr-credential-list">
            {selected.credentials.map((credential) => <article key={credential.id} className={credential.ready ? "ready" : ""}>
              <div><strong>{credential.label}</strong><span>{credential.ready ? text("可用", "Ready") : credential.enabled ? text("等待恢复", "Unavailable") : text("已停用", "Disabled")}</span></div>
              <small>{credential.has_api_key ? (isTingwu ? text("凭据组 ✓", "Bundle ✓") : "Key ✓") : (isTingwu ? text("凭据组 —", "Bundle —") : "Key —")}{credential.cooldown_until ? ` · ${text("冷却至", "Cooldown until")} ${new Date(credential.cooldown_until).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}` : ""}{credential.last_error_category ? ` · ${credential.last_error_category}` : ""}</small>
              <div className="asr-credential-actions"><button type="button" disabled={busy || !credential.has_api_key || !ports.canToggleCredentials} onClick={() => void setCredentialEnabled(credential, !credential.enabled)}>{credential.enabled ? text("停用", "Disable") : text("启用", "Enable")}</button><button type="button" className="danger-button" disabled={busy} onClick={() => void removeCredential(credential)}>{text("删除", "Remove")}</button></div>
            </article>)}
            {!selected.credentials.length ? <p className="asr-empty-state">{text("尚未保存凭据。普通配置检查仍是零网络、零上传。", "No credentials saved yet. The ordinary configuration check still performs zero network and zero upload.")}</p> : null}
          </div>
          <form className="asr-add-credential" onSubmit={(event) => void addCredential(event)}>
            <label><span>{text("凭据标签", "Credential label")}</span><input value={credentialLabel} onChange={(event) => setCredentialLabel(event.target.value)} placeholder={text("例如：主凭据", "For example: Primary credentials")} /></label>
            {isTingwu ? <>
              <label><span>AccessKey ID</span><input type="password" autoComplete="new-password" value={credentialAccessKeyId} onChange={(event) => setCredentialAccessKeyId(event.target.value)} placeholder={text("只在保存时发送", "Sent only when saved")} /></label>
              <label><span>AccessKey Secret</span><input type="password" autoComplete="new-password" value={credentialAccessKeySecret} onChange={(event) => setCredentialAccessKeySecret(event.target.value)} placeholder={text("只在保存时发送", "Sent only when saved")} /></label>
              <label><span>Tingwu AppKey</span><input type="password" autoComplete="new-password" value={credentialAppKey} onChange={(event) => setCredentialAppKey(event.target.value)} placeholder={text("只在保存时发送", "Sent only when saved")} /></label>
              <label><span>{text("北京地域私有 OSS Bucket", "Private Beijing OSS bucket")}</span><input value={credentialOssBucket} onChange={(event) => setCredentialOssBucket(event.target.value)} placeholder="example-private-bucket" /></label>
            </> : <label><span>API Key</span><input type="password" autoComplete="new-password" value={credentialKey} onChange={(event) => setCredentialKey(event.target.value)} placeholder={text(ports.keyPlaceholder[0], ports.keyPlaceholder[1])} /></label>}
            <button type="submit" disabled={busy || !credentialLabel.trim() || (isTingwu ? !(credentialAccessKeyId.trim() && credentialAccessKeySecret.trim() && credentialAppKey.trim() && credentialOssBucket.trim()) : !credentialKey.trim())}>{text("添加凭据", "Add credentials")}</button>
          </form>
        </section> : <section className="settings-panel asr-local-boundary"><span className="eyebrow">{text("本地边界", "Local boundary")}</span><h2>{text("Local ASR 不使用云端 Key", "Local ASR uses no cloud key")}</h2><p>{text("本地 adapter 不显示凭据池，也不会提供付费验证入口。启用它不会自动处理或上传任何节目。", "The local adapter has no credential pool or paid verification action. Enabling it does not automatically process or upload any episode.")}</p></section>}

        {!isLocal ? <section className="settings-panel asr-verification-panel">
          <div className="asr-section-heading"><div><span className="eyebrow">{text("真实连接证据", "Real connection evidence")}</span><h2>{text("连接验证", "Connection verification")}</h2><p>{text("只有下方按钮会打开二次确认；确认后生成新的幂等 ID，并只发送一次短虚构语音。", "Only the button below opens a second confirmation. Confirming creates a fresh idempotency ID and sends one short synthetic recording.")}</p></div><button type="button" className="asr-paid-trigger" disabled={busy || !adapterAvailable || selected.ready_credential_count === 0 || !ports.canRunPaidVerification} onClick={openPaidVerification}>{text("运行一次付费验证…", "Run one paid verification…")}</button></div>
          <details className="developer-disclosure"><summary>{text("验证记录", "Verification history")}</summary><div className="asr-run-list">
            {runs.map((run) => <article key={run.id}><div><strong>{run.status}</strong><span>#{run.attempt}</span><time dateTime={run.created_at}>{new Date(run.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}</time></div><p>{run.detected_language ? `${text("语言", "Language")}: ${run.detected_language}` : text("未返回语言", "No detected language")} · {run.speaker_count ?? 0} {text("位说话人", "speaker(s)")} · {run.word_count ?? 0} {text("词", "words")}</p><small>{run.latency_ms != null ? `${run.latency_ms}ms` : "—"}{run.provider_request_id_hint ? ` · request ${run.provider_request_id_hint}` : ""}{run.request_outcome ? ` · ${run.request_outcome}` : ""}</small></article>)}
            {!runs.length ? <p className="asr-empty-state">{text("尚无真实验证记录。", "No real verification runs yet.")}</p> : null}
          </div></details>
        </section> : null}
      </> : <div className="settings-panel asr-empty-state">{text("没有可用的 ASR 档案。", "No ASR profiles are available.")}</div>}

      {status ? <div className="inline-message asr-status-message" role="status">{status}</div> : null}
      <PaidASRVerificationDialog busy={busy} open={verificationOpen} profileName={selected?.display_name || "ASR provider"} onCancel={cancelPaidVerification} onConfirm={() => void confirmPaidVerification()} />
    </div>
  );
}
