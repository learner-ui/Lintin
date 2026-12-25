"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "../../../lib/api";
import { parseListKind } from "../../../lib/list-kind";
import { ListsContent, type EpisodeList, type ListsPort } from "./lists-content";
import { ListShareDialog } from "./list-share-dialog";

const port: ListsPort = {
  all: signal => api<EpisodeList[]>("/api/lists", { signal }),
  save: (editing, draft, signal) => api<EpisodeList>(editing ? "/api/lists/" + editing.id : "/api/lists", {
    method: editing ? "PUT" : "POST", signal, body: JSON.stringify(draft),
  }),
  remove: async (id, signal) => { await api("/api/lists/" + id, { method: "DELETE", signal }); },
};
const pendingListsPort: ListsPort = {
  all: () => new Promise<EpisodeList[]>(() => {}),
  save: () => new Promise<EpisodeList>(() => {}),
  remove: () => new Promise<void>(() => {}),
};

function ListsLibraryFallback() {
  return <ListsContent port={pendingListsPort} view="episodes" selectView={() => undefined} renderShare={() => null} />;
}

function ListsPageBody() {
  return <Suspense fallback={<ListsLibraryFallback />}><WebLists /></Suspense>;
}

function WebLists() {
  const params = useSearchParams();
  return <ListsContent port={port} view={parseListKind(params.get("kind")) || "episodes"} selectView={kind => {
    const url = new URL(window.location.href); url.searchParams.set("kind", kind); window.history.replaceState(null, "", url);
  }} renderShare={(id, close) => <ListShareDialog key={id} listId={id} onClose={close} />} />;
}

export default function ListsPage() {
  return <MemberOnlyPage><ListsPageBody /></MemberOnlyPage>;
}
