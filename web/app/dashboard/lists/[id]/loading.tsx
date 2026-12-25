"use client";

import { useLanguage } from "../../../../components/LanguageProvider";

export default function PersonalListRouteLoading() {
  const { text } = useLanguage();
  return <div className="loading-grid" role="status">{text("正在读取列表…", "Loading list…")}</div>;
}
