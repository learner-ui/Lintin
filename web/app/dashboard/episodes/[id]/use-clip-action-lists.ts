"use client";

import { useState } from "react";
import type { ListDraft } from "../../lists/list-editor";
import type { NamedList } from "./episode-types";

export type CreateClipList = (draft: ListDraft, signal: AbortSignal) => Promise<NamedList>;

/** Newly created lists must be selectable before a parent collection refresh completes. */
export function useClipActionLists(lists: NamedList[], createList: CreateClipList) {
  const [created, setCreated] = useState<NamedList[]>([]);
  async function create(draft: ListDraft, signal: AbortSignal) {
    const list = await createList(draft, signal);
    if (!signal.aborted) setCreated(items => [list, ...items.filter(item => item.id !== list.id)]);
    return list;
  }
  return { lists: [...created.filter(item => !lists.some(current => current.id === item.id)), ...lists], create };
}
