"use client";

import { useLanguage } from "../../../../components/LanguageProvider";

export default function ClipRouteLoading() {
  const { text } = useLanguage();
  return <section role="status">{text("正在读取片段…", "Loading clip…")}</section>;
}
