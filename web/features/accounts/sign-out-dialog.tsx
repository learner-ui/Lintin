"use client";

import { LibraryConfirmationDialog } from "../../components/LibraryConfirmationDialog";
import { useLanguage } from "../../components/LanguageProvider";

export function SignOutDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (signal: AbortSignal) => void | Promise<void> }) {
  const { text } = useLanguage();
  return <LibraryConfirmationDialog appearance="account" destructive
    title={text("退出登录", "Sign Out")}
    description={text("确定要退出登录吗？", "Are you sure you want to sign out?")}
    confirmLabel={text("退出登录", "Sign Out")}
    pendingLabel={text("正在退出…", "Signing out…")}
    onClose={onClose} onConfirm={async signal => { await onConfirm(signal); }} />;
}
