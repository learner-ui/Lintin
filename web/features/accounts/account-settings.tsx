"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AppIcon } from "../../components/AppIcon";
import { useLanguage } from "../../components/LanguageProvider";
import { ShellLink } from "../../components/ShellPlatform";
import { LibraryConfirmationDialog } from "../../components/LibraryConfirmationDialog";
import { accountProfile, type AccountProfile } from "./credentials";

export function HostedAccountSettings() {
  const { text } = useLanguage();
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [name, setName] = useState(""), [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false), [removeOpen, setRemoveOpen] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const account = await accountProfile.read(signal);
      if (!signal.aborted) { setProfile(account); setName(account.display_name || ""); setMessage(""); }
    } catch (error) { if (!signal.aborted) setMessage(error instanceof Error ? error.message : String(error)); }
  }, []);
  useEffect(() => { const controller = new AbortController(); queueMicrotask(() => { if (!controller.signal.aborted) void load(controller.signal); }); return () => { controller.abort(); pending.current?.abort(); }; }, [load]);
  async function save() {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true); setMessage("");
    try {
      const account = await accountProfile.saveName(name, controller.signal);
      if (!controller.signal.aborted) { setProfile(account); setName(account.display_name || ""); setMessage(text("昵称已保存。", "Nickname saved.")); }
    } catch (error) { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : String(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); pending.current = null; }
  }
  if (!profile) return <section className="settings-panel" role="status"><p>{message || text("正在读取账号…", "Loading account…")}</p>{message && <button className="settings-secondary-button" onClick={() => { const controller = new AbortController(); pending.current = controller; void load(controller.signal).finally(() => { pending.current = null; }); }}>{text("重试", "Retry")}</button>}</section>;
  return <>
    <header className="settings-section-heading settings-section-intro"><div><h1>{text("账户", "Account")}</h1><p>{text("管理你的个人资料、密码与账号。", "Manage your profile, password and account.")}</p></div></header>
    <section className="settings-panel settings-account-profile">
      <div className="settings-panel-heading"><h2>{text("个人资料", "Profile")}</h2><p>{text("设置用于显示的昵称。", "Set the name shown for your account.")}</p></div>
      <label className="settings-account-field"><span>{text("昵称", "Nickname")}</span><input value={name} maxLength={60} onChange={event => setName(event.target.value)} onBlur={() => { if (name !== (profile.display_name || "")) void save(); }} disabled={busy} autoComplete="nickname" /><small role="status">{busy ? text("保存中…", "Saving…") : message || text("可以使用真实姓名或昵称。", "Use your real name or a pseudonym.")}</small></label>
      <label className="settings-account-field"><span>{text("邮箱", "Email")}</span><div className="settings-email-field"><AppIcon name="email" size={14} /><input value={profile.email} disabled autoComplete="email" /></div><small>{text("邮箱是你的登录凭据，不能在这里更改。", "Your email is your login credential and cannot be changed here.")}</small></label>
    </section>
    <section className="settings-panel settings-account-action">
      <div className="settings-panel-heading"><h2>{text("密码", "Password")}</h2><p>{text("通过邮箱验证设置或更改此账号的密码。", "Verify your email to set or change this account’s password.")}</p></div>
      <ShellLink className="settings-secondary-button" href={`/login?mode=reset&next=${encodeURIComponent('/dashboard/settings?section=account')}`}><AppIcon name="key" size={16} />{text(profile.has_password ? "重置密码" : "设置密码", profile.has_password ? "Reset Password" : "Set Password")}</ShellLink>
      <small>{text("更新密码后，原有登录会话会失效，请重新登录。", "Updating your password signs out existing sessions.")}</small>
    </section>
    <section className="settings-panel settings-danger-zone">
      <div className="settings-panel-heading"><h2>{text("危险区域", "Danger Zone")}</h2><p>{text("永久删除账号、个人记录和本人独占的私有内容。", "Permanently delete your account, personal records and exclusively owned private content.")}</p></div>
      <p>{text("此操作不可撤销。公共共享节目和其他用户的数据会保留。", "This cannot be undone. Public shared episodes and other users’ data remain available.")}</p>
      <button className="settings-danger-button" disabled={!profile.can_delete} onClick={() => setRemoveOpen(true)}>{text("删除账号", "Delete Account")}</button>
      {!profile.can_delete && <small>{text("当前账号承担服务器管理职责，不能自助删除。", "This account is responsible for server administration and cannot delete itself.")}</small>}
    </section>
    {removeOpen && <DeleteAccountDialog email={profile.email} onClose={() => setRemoveOpen(false)} />}
  </>;
}

function DeleteAccountDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const { text } = useLanguage();
  const [code, setCode] = useState(""), [sent, setSent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function send() {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try { await accountProfile.requestDeleteCode(controller.signal); if (!controller.signal.aborted) setSent(true); }
    catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (!controller.signal.aborted) setBusy(false); request.current = null; }
  }
  return <LibraryConfirmationDialog appearance="account" destructive title={text("删除账号", "Delete Account")}
    description={text("验证邮箱后，永久删除此账号及个人数据。此操作不可撤销，已领取的注册积分不会重复发放。", "Verify your email to permanently delete this account and personal data. This cannot be undone; welcome credits cannot be claimed again.")}
    confirmLabel={text("永久删除账号", "Delete Account Permanently")} pendingLabel={text("正在删除…", "Deleting…")}
    confirmDisabled={!sent || code.length !== 6 || busy} onClose={onClose}
    onConfirm={async signal => { await accountProfile.remove(code, signal); if (!signal.aborted) window.location.assign('/dashboard/home'); }}>
    <label className="settings-account-field"><span>{email}</span><input aria-label={text("删除账号验证码", "Account deletion code")} placeholder={text("6 位验证码", "6-digit code")} value={code} maxLength={6} inputMode="numeric" autoComplete="one-time-code" onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} /></label>
    <button className="settings-secondary-button" disabled={busy || sent} onClick={() => void send()}>{sent ? text("验证码已发送", "Code sent") : busy ? text("正在发送…", "Sending…") : text("发送验证码", "Send Code")}</button>
    {error && <p role="alert">{error}</p>}
  </LibraryConfirmationDialog>;
}
