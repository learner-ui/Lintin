"use client";

import type { ComponentType, ReactNode } from "react";
import type { ShellImageProps } from "../../components/ShellPlatform";
import { useLanguage } from "../../components/LanguageProvider";
import styles from "./login.module.css";

export function LoginFrame({ Image, homeHref = "/dashboard/home", title, termsHref, privacyHref, children }: {
  Image: ComponentType<ShellImageProps>; homeHref?: string; title?: string;
  termsHref?: string; privacyHref?: string; children: ReactNode;
}) {
  const { text } = useLanguage();
  return <main className={styles.loginPage}>
    <div className={styles.loginStack}>
      <a className={styles.loginBrand} href={homeHref} aria-label={text("打开聆听首页", "Open Lintin dashboard")}>
        <Image src="/brand-mark.svg" alt="" width={48} height={48} priority /><span>聆听</span>
      </a>
      <div className={styles.loginPanelSlot}>
        <section className={styles.loginCard} aria-labelledby="login-title">
          <h1 id="login-title" className={title ? undefined : "sr-only"}>{title || text("登录", "Sign In")}</h1>
          {children}
          {termsHref && privacyHref && <p className={styles.loginLegal}>
            {text("继续即表示你同意我们的", "By proceeding, you agree to our")}<br />
            <a href={termsHref} target="_blank" rel="noopener noreferrer">{text("服务条款", "Terms of Service")}</a>
            {text(" 和 ", " and ")}
            <a href={privacyHref} target="_blank" rel="noopener noreferrer">{text("隐私说明", "Privacy Policy")}</a>
          </p>}
        </section>
      </div>
    </div>
  </main>;
}
