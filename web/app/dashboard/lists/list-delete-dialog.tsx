"use client";
import { LibraryDeleteDialog } from "../../../components/LibraryDeleteDialog";
import { useLanguage } from "../../../components/LanguageProvider";

export function ListDeleteDialog(props: { onClose: () => void; onDelete: (signal: AbortSignal) => Promise<void> }) {
  const { text } = useLanguage();
  return <LibraryDeleteDialog {...props} title={text("删除列表", "Delete list")} description={text("此操作无法撤销。", "This action is irreversible.")} />;
}
