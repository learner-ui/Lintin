"use client";

import { useLanguage } from "./LanguageProvider";
import { LibraryConfirmationDialog } from "./LibraryConfirmationDialog";

export function LibraryDeleteDialog({ title, description, onClose, onDelete }: { title: string; description: string; onClose: () => void; onDelete: (signal: AbortSignal) => Promise<void> }) {
  const { text } = useLanguage();
  return <LibraryConfirmationDialog title={title} description={description} destructive
    confirmLabel={text("删除", "Delete")} pendingLabel={text("正在删除…", "Deleting…")}
    onConfirm={onDelete} onClose={onClose} />;
}
