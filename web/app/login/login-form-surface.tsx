"use client";

import { useEffect, useRef, useState, type FormEvent, type ComponentType } from "react";
import type { ShellImageProps } from "../../components/ShellPlatform";
import { useLanguage } from "../../components/LanguageProvider";
import { AppIcon } from "../../components/AppIcon";
import { LoginFrame } from "./login-frame";
import styles from "./login.module.css";

const RESEND_SECONDS = 60;

export function LoginFormSurface({ Image, requestLoginCode, verifyLoginCode, onSuccess, homeHref = "/dashboard/home", backHref, termsHref, privacyHref, onBack }: {
  Image: ComponentType<ShellImageProps>;
  requestLoginCode: (email: string) => Promise<unknown>;
  verifyLoginCode: (email: string, code: string) => Promise<unknown>;
  onSuccess: () => void;
  homeHref?: string;
  backHref?: string;
  termsHref?: string;
  privacyHref?: string;
  onBack?: () => void;
}) {
  const { text } = useLanguage();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const pending = useRef(false), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function sendCode(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await requestLoginCode(email.trim());
      if (!mounted.current) return;
      setStep("code");
      setCode("");
      setCooldown(RESEND_SECONDS);
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (pending.current || code.length !== 6) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await verifyLoginCode(email.trim(), code);
      if (mounted.current) onSuccess();
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <LoginFrame Image={Image} homeHref={homeHref} termsHref={termsHref} privacyHref={privacyHref}
    title={step === "email" ? text("使用邮箱登录", "Sign In with Email") : text("输入验证码", "Enter verification code")}>
          {step === "email" ? <form className={styles.loginForm} onSubmit={sendCode}>
            <label className="sr-only" htmlFor="login-email">{text("邮箱", "Email")}</label>
            <input id="login-email" name="email" placeholder={text("邮箱", "Email")} type="email" autoComplete="email" inputMode="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={busy} />
            <button className={styles.loginPrimary} type="submit" disabled={busy}>{busy ? text("正在发送…", "Sending…") : text("发送验证码", "Send code")}</button>
          </form> : <form className={styles.loginForm} onSubmit={verify}>
            <p className={styles.loginHint}>{text(`验证码已发送至 ${email.trim()}，10 分钟内有效。`, `A code was sent to ${email.trim()} and is valid for 10 minutes.`)}</p>
            <label className="sr-only" htmlFor="login-code">{text("验证码", "Code")}</label>
            <input ref={codeRef} id="login-code" name="code" placeholder={text("6 位验证码", "6-digit code")} className={styles.loginCode} type="text" autoComplete="one-time-code" inputMode="numeric" pattern="\d{6}" maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={busy} />
            <button className={styles.loginPrimary} type="submit" disabled={busy || code.length !== 6}>{busy ? text("正在登录…", "Signing in…") : text("登录", "Sign in")}</button>
          </form>}
          {step === "email" ? onBack ? <button className={styles.loginSecondary} type="button" onClick={onBack}><AppIcon name="arrow-left" size={16} />{text("返回", "Back")}</button> : <a className={styles.loginSecondary} href={backHref || homeHref}><AppIcon name="arrow-left" size={16} />{text("返回", "Back")}</a> : <div className={styles.loginSecondaryRow}>
            <button type="button" className={styles.loginSecondary} onClick={() => { setStep("email"); setError(""); }} disabled={busy}>{text("更换邮箱", "Change email")}</button>
            <button type="button" className={styles.loginSecondary} onClick={() => void sendCode()} disabled={busy || cooldown > 0}>{cooldown > 0 ? text(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`) : text("重新发送", "Resend code")}</button>
          </div>}
          {error && <p className={styles.loginError} role="alert">{error}</p>}
  </LoginFrame>;
}
