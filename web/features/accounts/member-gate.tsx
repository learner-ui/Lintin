"use client";

import { useLanguage } from "../../components/LanguageProvider";
import { ShellLink } from "../../components/ShellPlatform";
import styles from "./member-gate.module.css";
import { loginUrl } from "./hosted-mode";

/** One shared sign-in gate for personal pages and actions (ADR 0001 游客预览).
 * Guests keep their navigation and can leave for the public home; the login
 * return path preserves the current page so the visitor lands back here. */
export function MemberGate({ title, description }: { title?: string; description?: string }) {
  const { text } = useLanguage();
  const current = typeof window === "undefined"
    ? "/dashboard/home"
    : `${window.location.pathname}${window.location.search}`;
  return <div className={styles.memberGate} role="region" aria-label={text("登录后可用", "Sign in to continue")}>
    <div className={styles.memberGateContent}>
      <h2>{title ?? text("登录后继续", "Sign in to continue")}</h2>
      <p>{description
        ?? text("这一页属于你的个人资料库，登录后即可使用。", "This page holds your personal library. Sign in to use it.")}</p>
      <div className={styles.memberGateActions}>
        <ShellLink className={styles.memberGatePrimary} href={loginUrl(current)}>
          {text("登录 / 注册", "Sign in / Sign up")}
        </ShellLink>
        <ShellLink className={styles.memberGateSecondary} href="/dashboard/home">
          {text("先逛逛公开内容", "Browse public content")}
        </ShellLink>
      </div>
    </div>
  </div>;
}
