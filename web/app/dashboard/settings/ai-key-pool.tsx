"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useLanguage } from "../../../components/LanguageProvider";

export type AIProviderKey = {
  id: number;
  label: string;
  enabled: boolean;
  cooling_down: boolean;
  has_api_key: boolean;
  created_at: string;
};

/** Extra keys of one model service; Web binds `/api/ai/providers/{id}/keys`, iOS has none. */
export type AIKeyPoolPorts = {
  list: (providerId: number | string, signal?: AbortSignal) => Promise<AIProviderKey[]>;
  add: (providerId: number | string, label: string, apiKey: string) => Promise<AIProviderKey[]>;
  setEnabled: (providerId: number | string, keyId: number, enabled: boolean) => Promise<AIProviderKey[]>;
  remove: (providerId: number | string, keyId: number) => Promise<AIProviderKey[]>;
};

/** Several keys answer one service in turn, spreading concurrent processing (2026-10-29).
 * Reuses the ASR credential panel so both developer tabs read the same way. */
export function AIKeyPool({ ports, providerId, providerName, ownKeySaved }: {
  ports: AIKeyPoolPorts;
  providerId: number | string;
  providerName: string;
  ownKeySaved: boolean;
}) {
  const { text, locale } = useLanguage();
  const [keys, setKeys] = useState<AIProviderKey[] | null>(null);
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    ports.list(providerId, controller.signal)
      .then((rows) => { if (!controller.signal.aborted) setKeys(rows); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : String(error)); });
    return () => controller.abort();
  }, [ports, providerId]);

  const apply = async (action: () => Promise<AIProviderKey[]>, done: string) => {
    if (busy) return;
    setBusy(true);
    setStatus("");
    try {
      setKeys(await action());
      setStatus(done);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = label.trim();
    const value = apiKey.trim();
    if (!name || !value) return;
    void apply(async () => {
      const rows = await ports.add(providerId, name, value);
      setLabel("");
      setApiKey("");
      return rows;
    }, text(`已添加“${name}”，下一次请求起参与轮询。`, `Added ${name}; it joins the rotation from the next request.`));
  };

  const rotating = (ownKeySaved ? 1 : 0) + (keys?.filter((key) => key.enabled && key.has_api_key).length ?? 0);
  const added = (iso: string) => new Date(iso).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US");

  return <section className="settings-panel asr-credential-panel ai-key-pool">
    <div className="asr-section-heading"><div>
      <span className="eyebrow">{text("并发", "Concurrency")}</span>
      <h2>{text("多 Key 轮询", "Key rotation")}</h2>
      <p>{text(
        `“${providerName}”共 ${rotating} 个 Key 轮流处理请求，上面的 API Key 是第 1 个。某个 Key 被限流时暂停 1 分钟，当次请求自动换下一个。Key 只在保存时发送，之后不再显示。`,
        `${rotating} keys answer “${providerName}” in turn; the API key above is the first. A rate-limited key rests for a minute and the request moves to the next one. Keys are sent only when saved and never shown again.`,
      )}</p>
    </div></div>
    <div className="asr-credential-list">
      {(keys ?? []).map((key) => <article key={key.id} className={key.enabled && key.has_api_key && !key.cooling_down ? "ready" : ""}>
        <div><strong>{key.label}</strong><span>{!key.enabled ? text("已停用", "Disabled") : key.cooling_down ? text("限流冷却中", "Resting") : text("轮询中", "In rotation")}</span></div>
        <small>{key.has_api_key ? "Key ✓" : "Key —"} · {text(`添加于 ${added(key.created_at)}`, `Added ${added(key.created_at)}`)}</small>
        <div className="asr-credential-actions">
          <button type="button" disabled={busy || !key.has_api_key} onClick={() => void apply(() => ports.setEnabled(providerId, key.id, !key.enabled), key.enabled ? text(`已停用“${key.label}”。`, `${key.label} disabled.`) : text(`已启用“${key.label}”。`, `${key.label} enabled.`))}>{key.enabled ? text("停用", "Disable") : text("启用", "Enable")}</button>
          <button type="button" className="danger-button" disabled={busy} onClick={() => void apply(() => ports.remove(providerId, key.id), text(`已删除“${key.label}”及其密钥。`, `${key.label} and its key were deleted.`))}>{text("删除", "Remove")}</button>
        </div>
      </article>)}
      {keys && !keys.length ? <p className="asr-empty-state">{text("还没有额外的 Key，目前只用上面的 API Key。", "No extra keys yet; only the API key above is used.")}</p> : null}
    </div>
    <form className="asr-add-credential" onSubmit={add}>
      <label><span>{text("Key 名称", "Key name")}</span><input value={label} disabled={busy} maxLength={40} onChange={(event) => setLabel(event.target.value)} placeholder={text("例如：子账号 2", "For example: Account 2")} /></label>
      <label><span>API Key</span><input type="password" autoComplete="new-password" value={apiKey} disabled={busy} onChange={(event) => setApiKey(event.target.value)} placeholder={text("只在保存时发送", "Sent only when saved")} /></label>
      <button type="submit" disabled={busy || !label.trim() || !apiKey.trim()}>{busy ? text("处理中…", "Working…") : text("添加 Key", "Add key")}</button>
    </form>
    {status ? <div className="inline-message" role="status">{status}</div> : null}
  </section>;
}
