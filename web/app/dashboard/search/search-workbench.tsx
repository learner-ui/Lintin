"use client";
import { usePublicBrowsing } from "../../../features/accounts/session-context";
import { preparePublicSearch, loadPublicSearchPreview } from "../../../lib/public-search";

import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useMemo } from "react";
import { loadSearchPreview, prepareContentSearch } from "../../../lib/content-search";
import { SearchWorkbenchSurface, type SearchNavigation } from "./search-workbench-surface";

export default function SearchWorkbench() {
  const router = useRouter();
  const guest = usePublicBrowsing();
  const searchParams = useSearchParams();
  const navigation = useMemo<SearchNavigation>(() => ({
    push: path => startTransition(() => router.push(path)),
    replace: path => startTransition(() => router.replace(path, { scroll: false })),
  }), [router]);
  return <SearchWorkbenchSurface prepare={guest ? preparePublicSearch : prepareContentSearch} routeQuery={searchParams.get("q") || ""}
    requestedTab={searchParams.get("tab")} navigation={navigation} loadPreview={guest ? loadPublicSearchPreview : loadSearchPreview} />;
}
