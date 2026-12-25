import { Suspense } from "react";
import { SearchPageClient } from "./search-page-client";

export default function SearchPage() {
  return <Suspense fallback={<div className="loading-grid">正在打开搜索…</div>}><SearchPageClient /></Suspense>;
}
