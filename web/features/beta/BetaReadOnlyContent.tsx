"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { betaPageAllowed, betaReadOnly } from "./beta-mode";
import styles from "./beta-notice.module.css";

export function BetaReadOnlyContent({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (!betaReadOnly) return children;
  return <>
    <aside className={styles.betaNotice} aria-label="只读 Beta">
      <strong>只读 Beta</strong>
      <span>仅展示和搜索演示资料库。AI、导入、共享修改与播放进度保存已关闭。</span>
      <Link href="/dashboard/episodes">查看演示单集</Link>
    </aside>
    {betaPageAllowed(pathname) ? children : <p className={styles.betaUnavailable} role="status">此功能在只读 Beta 中已关闭。</p>}
  </>;
}
