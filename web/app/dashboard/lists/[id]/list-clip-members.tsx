"use client";

import { usePlayerControl } from "../../../../components/PlayerProvider";
import { api } from "../../../../lib/api";
import type { NamedList } from "../../episodes/[id]/episode-types";
import type { LibraryClip } from "../../clips/library-clip-types";
import { createListOverHttp } from "../list-create-api";
import { ListClipMembersSurface, type ListClipPort } from "./list-clip-members-surface";

const webPort: Omit<ListClipPort, "startClipReview"> = {
  lists: signal => api<NamedList[]>("/api/lists", { signal }),
  change: async (clip, list, signal) => {
    const path = list === undefined ? `/api/clips/${clip.id}` : list ? `/api/lists/${list.id}/clips/${clip.id}` : `/api/clips/${clip.id}/list`;
    await api(path, { method: list ? "PUT" : "DELETE", signal });
  },
  createList: createListOverHttp,
};

export function ListClipMembers({ clips, onRemove }: { clips: LibraryClip[]; onRemove: (id: string) => void }) {
  const { startClipReview } = usePlayerControl();
  return <ListClipMembersSurface clips={clips} onRemove={onRemove} port={{ ...webPort, startClipReview }} />;
}
