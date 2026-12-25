"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { AppIcon } from "../../components/AppIcon";
import { useLanguage } from "../../components/LanguageProvider";
import { passwordAuth } from "../../features/accounts/credentials";
import { verifyLoginCode } from "../../features/accounts/session";
import { LoginFrame } from "./login-frame";
import styles from "./login.module.css";

export type PasswordMode = "password" | "signup" | "reset";

export function PasswordForm({ mode, initialEmail, onNavigate, onSuccess }: {
  mode: PasswordMode; initialEmail: string;
  onNavigate: (mode: PasswordMode | "choice" | "email", email: string) => void; onSuccess: () => void;
}) {
  const { text } = useLanguage();
  const [email, setEmail] = useState(initialEmail), [password, setPassword] = useState("");
  const [code, setCode] = useState(""), [codeStep, setCodeStep] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false), [cooldown, setCooldown] = useState(0);
  const pending = useRef<AbortController | null>(null), alive = useRef(false);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; pending.current?.abort(); }; }, []);
  useEffect(() => { if (codeStep) codeRef.current?.focus(); }, [codeStep]);
  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function act(work: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(""); setNotice("");
    try { await work(controller.signal); }
    catch (reason) { if (alive.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = null; if (alive.current) setBusy(false); }
  }

  async function send(signal: AbortSignal) {
    if (mode === "signup") await passwordAuth.signup(email.trim(), password, signal);
    else await passwordAuth.requestReset(email.trim(), signal);
    if (!alive.current || signal.aborted) return;
    setCodeStep(true); setCode(""); setCooldown(60);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act(async signal => {
      if (mode === "password") {
        await passwordAuth.login(email.trim(), password, signal);
        if (alive.current && !signal.aborted) onSuccess();
      } else if (!codeStep) await send(signal);
      else if (mode === "signup") {
        await verifyLoginCode(email.trim(), code, signal);
        if (alive.current && !signal.aborted) onSuccess();
      } else {
        await passwordAuth.reset(email.trim(), code, password, signal);
        if (alive.current && !signal.aborted) { setCodeStep(false); setPassword(""); setNotice(text("密码已更新，请使用密码登录。", "Password updated. Sign in with your new password.")); }
      }
    });
  }

  const title = codeStep ? text("验证邮箱", "Verify Email") : mode === "password" ? text("使用密码登录", "Sign In with Password") : mode === "signup" ? text("创建账号", "Create Account") : text("设置或找回密码", "Reset Password");
  const passwordVisible = mode !== "reset" || codeStep;
  return <LoginFrame Image={Image} title={title} termsHref="/terms" privacyHref="/privacy">
    <form className={styles.loginForm} onSubmit={submit}>
      {codeStep ? <>
        <p className={styles.loginHint}>{text(`验证码已发送至 ${email.trim()}，请使用最新收到的验证码。`, `A code was sent to ${email.trim()}. Use the newest code.`)}</p>
        <label className="sr-only" htmlFor="password-code">{text("验证码", "Code")}</label>
        <input ref={codeRef} id="password-code" name="code" placeholder={text("6 位验证码", "6-digit code")} type="text" inputMode="numeric" autoComplete="one-time-code" required maxLength={6} pattern="\d{6}" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={busy} />
      </> : <>
        <label className="sr-only" htmlFor="password-email">{text("邮箱", "Email")}</label>
        <input id="password-email" name="email" placeholder={text("邮箱", "Email")} type="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={busy} />
      </>}
      {passwordVisible && !(mode === "signup" && codeStep) && <>
        <label className="sr-only" htmlFor="account-password">{text("密码", "Password")}</label>
        <input id="account-password" name="password" type="password" autoComplete={mode === "password" ? "current-password" : "new-password"} placeholder={text("密码", "Password")} required maxLength={128} minLength={mode === "password" ? undefined : 8} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
        {mode !== "password" && <p className={styles.loginHint}>{text("密码至少 8 位，包含英文大写、小写字母和数字。", "Use at least 8 characters, including an uppercase letter, a lowercase letter and a number.")}</p>}
      </>}
      <button className={styles.loginPrimary} type="submit" disabled={busy || (codeStep && code.length !== 6)}>{busy ? text("正在处理…", "Please wait…") : codeStep ? mode === "reset" ? text("设置密码", "Set Password") : text("验证并创建账号", "Verify and Create Account") : mode === "password" ? text("登录", "Sign In") : mode === "signup" ? text("创建账号", "Create Account") : text("发送验证码", "Send Code")}</button>
    </form>
    {mode === "password" && <div className={styles.loginSecondaryRow}>
      <button className={`${styles.loginSecondary} ${styles.loginOutline}`} onClick={() => onNavigate("signup", email)}>{text("创建账号", "Create Account")}</button>
      <button className={`${styles.loginSecondary} ${styles.loginOutline}`} onClick={() => onNavigate("reset", email)}>{text("忘记密码？", "Forgot Password?")}</button>
    </div>}
    {codeStep && <div className={styles.loginSecondaryRow}>
      <button className={styles.loginSecondary} disabled={busy} onClick={() => { setCodeStep(false); setError(""); }}>{text("更换邮箱", "Change Email")}</button>
      <button className={styles.loginSecondary} disabled={busy || cooldown > 0} onClick={() => void act(send)}>{cooldown ? text(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`) : text("重新发送", "Resend")}</button>
    </div>}
    {error && <><p className={styles.loginError} role="alert">{error}</p>{mode === "password" && <div className={styles.loginSecondaryRow}>
      <button className={styles.loginSecondary} onClick={() => onNavigate("email", email)}>{text("使用验证码登录", "Sign in with a code")}</button>
      <button className={styles.loginSecondary} onClick={() => onNavigate("reset", email)}>{text("重设密码", "Reset password")}</button>
    </div>}</>}
    {notice && <><p className={styles.loginHint} role="status">{notice}</p><button className={styles.loginSecondary} onClick={() => onNavigate("password", email)}>{text("使用密码登录", "Sign In with Password")}</button></>}
    <button className={styles.loginSecondary} disabled={busy} onClick={() => onNavigate("choice", email)}><AppIcon name="arrow-left" size={16} />{text("返回", "Back")}</button>
  </LoginFrame>;
}
