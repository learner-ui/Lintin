"use client";

import Link from "../features/accounts/episode-link";
import { useLanguage } from "./LanguageProvider";
import { useImportJob } from "./use-import-job";
import { ImportFlowSurface } from "./ImportFlowSurface";

export function ImportFlowDialog({ url, limit, ...callbacks }: {
  url: string; limit: number; onClose: () => void; onError: (message: string) => void;
}) {
  const { text } = useLanguage();
  const controller = useImportJob(url, limit, text("导入失败", "Import failed"));
  return <ImportFlowSurface url={url} controller={controller} Link={Link} {...callbacks} />;
}
