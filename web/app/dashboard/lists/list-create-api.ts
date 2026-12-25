import { api } from "../../../lib/api";
import type { NamedList } from "../episodes/[id]/episode-types";
import type { ListDraft } from "./list-editor";

/** Web HTTP adapter for shared dialogs that create a list; iOS injects its native client. */
export function createListOverHttp(draft: ListDraft, signal: AbortSignal) {
  return api<NamedList>("/api/lists", { method: "POST", signal, body: JSON.stringify(draft) });
}
