"use client";

import Link from "next/link";

import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";
import styles from "./route-error.module.css";

type RouteErrorProps = {
  variant?: "error" | "not-found";
  digest?: string;
  onRetry?: () => void;
  /** Root-level boundaries render outside the dashboard shell and own the viewport. */
  fullHeight?: boolean;
};

/**
 * Shared route-level failure surface.
 *
 * Next renders `error.tsx`/`not-found.tsx` inside the nearest layout, so this
 * keeps the shell when mounted under `dashboard/` and stays shell-free at the
 * root. Copy stays factual; there is no marketing or recovery claim.
 */
export function RouteError({
  variant = "error",
  digest,
  onRetry,
  fullHeight = false,
}: RouteErrorProps) {
  const { text } = useLanguage();
  const notFound = variant === "not-found";
  return (
    <div
      className={`${styles.routeError}${fullHeight ? ` ${styles.fullHeight}` : ""}`}
      data-route-error={variant}
    >
      <span className={styles.mark} aria-hidden="true">
        <AppIcon name={notFound ? "compass" : "circle-slash"} size={22} strokeWidth={1.8} />
      </span>
      <h1 className={styles.title}>
        {notFound
          ? text("页面不存在", "Page not found")
          : text("页面暂时无法显示", "This page could not be shown")}
      </h1>
      <p className={styles.description}>
        {notFound
          ? text("链接可能已失效，或内容已被删除。", "The link may be stale, or the content no longer exists.")
          : text(
              "渲染时遇到问题。可以重试，或回到首页继续。",
              "Something failed while rendering. Retry, or continue from the home page.",
            )}
      </p>
      <div className={styles.actions}>
        {onRetry ? (
          <button type="button" className={styles.primary} onClick={onRetry}>
            {text("重试", "Retry")}
          </button>
        ) : null}
        <Link className={styles.secondary} href="/dashboard/home">
          {text("返回首页", "Back to home")}
        </Link>
      </div>
      {digest ? (
        <p className={styles.digest}>
          {text("错误编号", "Error digest")}: {digest}
        </p>
      ) : null}
    </div>
  );
}
