"use client";

import { useLanguage } from "../../../../components/LanguageProvider";
import { DiscoveryLoading } from "../../../../features/discovery/discovery-loading";
import transition from "../../../../features/discovery/discovery-transition.module.css";

export default function EditorialCollectionRouteLoading() {
  const { text } = useLanguage();
  return <main className={`editorial-collection-detail ${transition.frame} ${transition.pendingDetail}`}>
    <DiscoveryLoading detail label={text("加载中…", "Loading...")} />
  </main>;
}
