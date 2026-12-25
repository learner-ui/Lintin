"use client";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { safeNextPath } from "../../features/accounts/hosted-mode";
import { requestLoginCode, verifyLoginCode } from "../../features/accounts/session";
import { LoginFormSurface } from "./login-form-surface";
import { useState } from "react";
import { LoginFrame } from "./login-frame";
import { PasswordForm, type PasswordMode } from "./password-form";
import { AppIcon } from "../../components/AppIcon";
import { useLanguage } from "../../components/LanguageProvider";
import styles from "./login.module.css";

export function LoginForm() {
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const { text } = useLanguage();
  const [mode, setMode] = useState<PasswordMode | "choice" | "email">(() => ["password", "signup", "reset"].includes(params.get("mode") || "") ? params.get("mode") as PasswordMode : "choice");
  const [email, setEmail] = useState("");
  const onSuccess = () => window.location.assign(next);
  if (mode === "email") return <LoginFormSurface homeHref="/dashboard/home" backHref={next} termsHref="/terms" privacyHref="/privacy" Image={Image} requestLoginCode={requestLoginCode} verifyLoginCode={verifyLoginCode} onBack={() => setMode("choice")} onSuccess={onSuccess} />;
  if (mode !== "choice") return <PasswordForm key={mode} mode={mode} initialEmail={email} onNavigate={(nextMode, address) => { setEmail(address); setMode(nextMode); }} onSuccess={onSuccess} />;
  return <LoginFrame Image={Image} termsHref="/terms" privacyHref="/privacy">
    <button className={`${styles.loginSecondary} ${styles.loginEmailChoice}`} onClick={() => setMode("email")}><AppIcon name="email" size={20} />{text("使用邮箱继续", "Continue with Email")}</button>
    <button className={styles.loginSecondary} onClick={() => setMode("password")}>{text("使用密码登录", "Sign In with Password")}</button>
  </LoginFrame>;
}
