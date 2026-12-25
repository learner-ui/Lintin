"use client";

import { AppIcon } from "../../components/AppIcon";
import { ShellLink } from "../../components/ShellPlatform";
import { useLanguage } from "../../components/LanguageProvider";
import styles from "./episode-preview-banner.module.css";

export function EpisodePreviewBanner({ href }: { href: string }) {
  const { text } = useLanguage();
  return <div className={styles.previewBanner}>
    <AppIcon name="eye" size={16} className={styles.previewEye} />
    <strong>{text("免费预览", "Preview")}</strong>
    <span className={styles.previewDescription}>{text("这期节目可以免费阅读全文", "This episode is free to read in full")}</span>
    <ShellLink href={href} className={styles.previewSignIn}><AppIcon name="log-in" size={16} />{text("登录", "Sign in")}</ShellLink>
  </div>;
}
