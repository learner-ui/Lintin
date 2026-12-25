"use client";

import { FormEvent, useEffect, useId, useState } from "react";
import { SettingsInfoDialog } from "./settings-info-dialog";
import { LibrarySelect } from "../../../components/LibrarySelect";
import { useLanguage } from "../../../components/LanguageProvider";
import { AIKeyPool, type AIKeyPoolPorts } from "./ai-key-pool";

const manualModelValue = "__manual_model__";

export type AIProvider = {
  /** Web profiles are numeric; device profiles are UUIDs with a revision for optimistic writes. */
  id?: number | string;
  revision?: number;
  provider_name: string;
  base_url: string;
  api_mode: "auto" | "responses" | "chat_completions";
  model: string;
  reasoning_effort: string;
  enabled: boolean;
  is_active: boolean;
  has_api_key: boolean;
  last_tested_at?: string | null;
  last_test_status?: string | null;
  last_test_message?: string | null;
  /** Keys answering in turn: the profile's own key plus enabled extra keys (Web only). */
  key_count?: number;
};

const blankProvider: AIProvider = {
  provider_name: "OpenAI Compatible",
  base_url: "",
  api_mode: "auto",
  model: "",
  reasoning_effort: "default",
  enabled: false,
  is_active: false,
  has_api_key: false,
};

export const localCPAProvider: AIProvider = {
  ...blankProvider,
  provider_name: "CPA / CLIProxyAPI",
  base_url: "http://127.0.0.1:8317/v1",
  api_mode: "chat_completions",
};

function isLocalCPAProvider(provider: AIProvider) {
  const baseUrl = provider.base_url.trim().replace(/\/+$/, "").toLowerCase();
  // Loopback on the same computer, or a LAN IP (a phone reaching a Mac-hosted CPA over Wi-Fi).
  const isLocalURL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?(?:\/v1)?$/.test(baseUrl);
  return baseUrl === "http://127.0.0.1:8317/v1"
    || baseUrl === "http://localhost:8317/v1"
    || (isLocalURL && baseUrl.endsWith(":8317/v1"))
    || (provider.provider_name.toLowerCase().includes("cliproxyapi") && isLocalURL);
}

/** Transport for the shared model-service panel: Web binds `/api/ai/*`, iOS the device provider plugin. */
export type LLMProviderPorts = {
  list: (signal?: AbortSignal) => Promise<AIProvider[]>;
  save: (draft: AIProvider, options: { apiKey?: string; clearKey: boolean; enable?: boolean }) => Promise<AIProvider>;
  activate: (saved: AIProvider) => Promise<unknown>;
  previewModels: (draft: AIProvider, apiKey?: string) => Promise<string[]>;
  test: (saved: AIProvider) => Promise<string>;
  remove: (saved: AIProvider) => Promise<unknown>;
  /** Where saved keys live on this platform, shown on the key field. */
  keyStorageNote: [string, string];
  /** The CPA preset of the Add menu and its label (this computer on Web, a LAN Mac on iOS). */
  localPreset: AIProvider;
  localPresetLabel: [string, string];
  /** Extra keys used in rotation; platforms without it show no key pool. */
  keyPool?: AIKeyPoolPorts;
};

function notifyAISettingsChanged() {
  const revision = Date.now().toString();
  window.localStorage.setItem("pnlab-ai-settings-revision", revision);
  window.dispatchEvent(new Event("pnlab-ai-settings-updated"));
}

export function LLMProviderSettingsSurface({ ports }: { ports: LLMProviderPorts }) {
  const providerNameId = useId();
  const { text } = useLanguage();
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [ai, setAI] = useState<AIProvider>(blankProvider);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  async function refreshProviders(preferredId?: number | string) {
    const list = await ports.list();
    setProviders(list);
    const selected = list.find((item) => item.id === preferredId)
      || list.find((item) => item.id === ai.id)
      || list.find((item) => item.is_active)
      || list[0];
    if (selected) setAI(selected);
    return list;
  }

  useEffect(() => {
    const controller = new AbortController();
    ports.list(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setProviders(list);
        setAI(list.find((item) => item.is_active) || list[0] || blankProvider);
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setStatus(error.message); });
    return () => controller.abort();
  }, [ports]);

  function chooseProvider(provider: AIProvider) {
    setAI(provider);
    setApiKey("");
    setModels([]);
    setStatus("");
  }

  function addProvider() {
    chooseProvider({ ...blankProvider });
  }

  function addLocalCPAProvider() {
    chooseProvider({ ...ports.localPreset });
  }

  async function saveSettings(options?: { clearKey?: boolean; enable?: boolean }) {
    setBusy(true);
    setStatus("");
    try {
      const saved = await ports.save(ai, { apiKey: apiKey.trim() || undefined, clearKey: Boolean(options?.clearKey), enable: options?.enable });
      setApiKey("");
      await refreshProviders(saved.id);
      notifyAISettingsChanged();
      setStatus(options?.clearKey ? text("该配置的 API Key 已删除。", "This profile's API key was removed.") : text("模型配置已保存。", "AI provider profile saved."));
      return saved;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : text("保存失败", "Save failed"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    await saveSettings();
  }

  async function activateProvider() {
    const saved = await saveSettings({ enable: true });
    if (!saved?.id) return;
    setBusy(true);
    try {
      await ports.activate(saved);
      await refreshProviders(saved.id);
      notifyAISettingsChanged();
      setStatus(text(`已切换到 ${saved.model}。`, `Switched to ${saved.model}.`));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : text("切换失败", "Switch failed"));
    } finally {
      setBusy(false);
    }
  }

  async function loadModels() {
    if (busy) return;
    setBusy(true);
    setStatus("");
    try {
      const loaded = await ports.previewModels(ai, apiKey.trim() || undefined);
      setModels(loaded);
      setStatus(loaded.length ? text(`读取到 ${loaded.length} 个模型。`, `Found ${loaded.length} models.`) : text("服务可连接，但没有返回模型列表。", "Provider connected but returned no models."));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : text("模型读取失败", "Could not load models"));
    } finally {
      setBusy(false);
    }
  }

  async function testProvider() {
    if (!ai.id || busy) return;
    const saved = ai;
    setBusy(true);
    try {
      const message = await ports.test(saved);
      setStatus(text(`测试成功：${message}`, `Test succeeded: ${message}`));
      await refreshProviders(saved.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : text("测试失败", "Test failed"));
    } finally {
      setBusy(false);
    }
  }

  async function deleteProvider() {
    if (!ai.id || busy) return;
    setBusy(true);
    try {
      await ports.remove(ai);
      setDeleteOpen(false);
      chooseProvider({ ...blankProvider });
      await refreshProviders();
      notifyAISettingsChanged();
      setStatus(text("服务已删除。", "Service deleted."));
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); setDeleteOpen(false); }
    finally { setBusy(false); }
  }

  const savedModel = providers.find(provider => provider.id === ai.id)?.model || "";
  const selectableModels = Array.from(new Set([...models, savedModel].map((model) => model.trim()).filter(Boolean)));
  const modelIsListed = selectableModels.includes(ai.model);
  const isLocalCPA = isLocalCPAProvider(ai);
  const hasUsableApiKey = ai.has_api_key || Boolean(apiKey.trim());
  const hasSelectedModel = Boolean(ai.model.trim());
  const canEnableProvider = hasUsableApiKey && hasSelectedModel;
  const canLoadModels = Boolean(ai.provider_name.trim() && ai.base_url.trim() && hasUsableApiKey);
  const canSetCurrent = canEnableProvider;
  const savedProfile = providers.find(provider => provider.id === ai.id);
  const draftSaved = Boolean(savedProfile && !apiKey && ["provider_name", "base_url", "api_mode", "model", "reasoning_effort"].every(key => ai[key as keyof AIProvider] === savedProfile[key as keyof AIProvider]));
  const canTestProvider = draftSaved && hasUsableApiKey && hasSelectedModel;

  return (
    <>
      <form className="settings-panel ai-settings-card" onSubmit={submit}>
        <div className="ai-settings-heading"><div><h2>{text("模型服务", "Model services")}</h2></div><details className="developer-add-service"><summary>{text("＋ 添加服务", "+ Add service")}</summary><div><button type="button" disabled={busy} onClick={(event) => { addProvider(); event.currentTarget.closest("details")!.open = false; }}>{text("OpenAI 兼容服务", "OpenAI-compatible service")}</button><button type="button" disabled={busy} data-provider-preset="cpa-local" onClick={(event) => { addLocalCPAProvider(); event.currentTarget.closest("details")!.open = false; }}>{text(ports.localPresetLabel[0], ports.localPresetLabel[1])}</button></div></details></div>

        <label className="developer-service-picker"><span>{text("服务", "Service")}</span><LibrarySelect variant="settings" leadingIcon="sliders" className="developer-select" label={text("选择模型服务", "Choose model service")} value={String(ai.id ?? "new")} disabled={busy} onChange={(value) => { const selected = providers.find(item => String(item.id) === value); if (selected) chooseProvider(selected); }} options={[...(!ai.id ? [{value:"new",label:text("新服务", "New service")}] : []), ...providers.map(provider => ({value:String(provider.id),label:`${provider.provider_name} · ${provider.model || text("未选择模型", "No model")}${provider.is_active ? text(" · 当前使用", " · Current") : ""}`}))]} /><small>{ai.is_active ? text("当前默认服务", "Current default service") : ai.has_api_key ? text("已保存密钥", "Key saved") : text("尚未配置密钥", "Key required")}</small></label>

        <div className="ai-form-grid">
          <div className="developer-name-field"><div className="developer-name-heading"><label htmlFor={providerNameId}>{text("服务名称", "Provider name")}</label><span className="developer-active-status">{ai.is_active && ai.enabled ? text("使用中", "In use") : text("未启用", "Inactive")}</span></div><input id={providerNameId} disabled={busy} value={ai.provider_name} onChange={(event) => setAI({ ...ai, provider_name: event.target.value })} placeholder="OpenAI Compatible" /></div>
          <label className="developer-url-field"><span>{text("接口地址", "API base URL")}</span><input disabled={busy} value={ai.base_url} onChange={(event) => setAI({ ...ai, base_url: event.target.value })} placeholder="https://provider.example/v1" /></label>

          <label className="developer-key-field"><span>{isLocalCPA ? text("CPA 普通 API Key", "CPA proxy API key") : "API Key"}</span><input disabled={busy} type="password" title={text(ports.keyStorageNote[0], ports.keyStorageNote[1])} autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={ai.has_api_key ? text("该档案已保存 Key；留空即保留", "This profile has a saved key; leave blank to keep it") : text("输入该档案的 API Key", "Enter this profile's API key")} /></label>

          <div className="developer-model-field">
            <span className="developer-field-heading"><span>{text("模型", "Model")}</span><button type="button" disabled={busy || !canLoadModels} onClick={() => void loadModels()}>{busy ? text("处理中…", "Working…") : text("拉取模型", "Fetch models")}</button></span>
            <div className="model-picker">
              <LibrarySelect variant="settings" leadingIcon="sliders" className="developer-select" label={text("选择已读取的模型", "Choose a loaded model")} value={modelIsListed ? ai.model : manualModelValue} disabled={busy} onChange={(value) => { setAI({ ...ai, model: value === manualModelValue ? "" : value }); if (value !== manualModelValue) setStatus(text(`已选择模型 ${value}，启用并保存后即可使用。`, `Selected ${value}. Enable and save the profile to use it.`)); }} options={[...selectableModels.map(model => ({value:model,label:model})), {value:manualModelValue,label:selectableModels.length ? text("手动输入其他模型…", "Enter another model…") : text("尚未读取模型", "Models not loaded")}]} />
              {!modelIsListed ? <input disabled={busy} aria-label={text("手动输入模型", "Enter model manually")} value={ai.model} onChange={(event) => setAI({ ...ai, model: event.target.value })} placeholder="model-name" /> : null}
            </div>
          </div>

        </div>
        <details className="developer-disclosure"><summary>{text("高级设置", "Advanced settings")}</summary><div className="ai-form-grid">          <label><span>{text("接口模式", "API mode")}</span><LibrarySelect variant="settings" leadingIcon="sliders" className="developer-select" label={text("接口模式", "API mode")} value={ai.api_mode} disabled={busy} onChange={(value) => setAI({ ...ai, api_mode: value })} options={[{value:"auto",label:text("自动（先 Responses，后 Chat）", "Auto (Responses, then Chat)")},{value:"responses",label:"Responses API"},{value:"chat_completions",label:"Chat Completions"}]} /></label>          <label><span>{text("推理强度", "Reasoning effort")}</span><LibrarySelect variant="settings" leadingIcon="sliders" className="developer-select" label={text("推理强度", "Reasoning effort")} value={ai.reasoning_effort} disabled={busy} onChange={(value) => setAI({ ...ai, reasoning_effort: value })} options={[{value:"default",label:text("默认 / 不发送", "Default / omit")}, ...["none","minimal","low","medium","high","xhigh","max"].map(value => ({value,label:value === "none" ? text("none（关闭思考，最快）", "none (thinking off, fastest)") : value}))]} /></label></div></details>
        {status ? <div className="inline-message" role="status">{status}</div> : null}
        <div className="ai-form-actions"><button type="submit" className="primary-button" disabled={busy}>{busy ? text("处理中…", "Working…") : text("保存档案", "Save profile")}</button>{ai.id && (!ai.is_active || !ai.enabled) ? <button type="button" onClick={() => void activateProvider()} disabled={busy || !canSetCurrent}>{text("启用", "Enable")}</button> : null}</div>
        <div className="developer-secondary-actions"><button type="button" aria-describedby="developer-test-fee-note" onClick={() => void testProvider()} disabled={busy || !canTestProvider}>{text("测试", "Test")}</button>{ai.id ? <button type="button" className="danger-button" disabled={busy} onClick={() => setDeleteOpen(true)}>{text("删除服务", "Delete service")}</button> : null}</div>
        <p id="developer-test-fee-note" className="developer-test-note">{text("测试会发送一次模型请求，可能产生费用。", "Testing sends one model request and may incur charges.")}</p>

      </form>

      {ports.keyPool && savedProfile?.id !== undefined ? <AIKeyPool key={String(savedProfile.id)} ports={ports.keyPool} providerId={savedProfile.id} providerName={savedProfile.provider_name} ownKeySaved={savedProfile.has_api_key} /> : null}

      {deleteOpen ? <SettingsInfoDialog title={text("删除服务", "Delete service")} description={ai.is_active ? text("这是当前服务，请先启用另一个服务再删除。", "Enable another service before deleting the current one.") : text(`删除“${ai.provider_name}”及其密钥，保留历史生成记录。`, `Delete ${ai.provider_name} and its key; historical outputs are kept.`)} onClose={() => setDeleteOpen(false)} onConfirm={ai.is_active ? undefined : () => void deleteProvider()} confirmLabel={text("删除", "Delete")} busy={busy} /> : null}
    </>
  );
}
