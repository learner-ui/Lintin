export type MindmapViewMode = "graph" | "outline";

/**
 * The Graph/Outline choice is a single global preference, not a per-episode
 * one: on the reference, choosing Outline on one episode makes the next
 * episode's Mindmap tab open in Outline too, and the choice survives a reload.
 * Podwise keeps it client-side (no request leaves the page when toggling), so
 * the local counterpart is one localStorage key. Anything unrecognised falls
 * back to the responsive default so a stale or hand-edited value cannot wedge
 * the view.
 */
export const MINDMAP_VIEW_PREFERENCE_KEY = "pnlab-mindmap-view";

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function isMindmapViewMode(value: unknown): value is MindmapViewMode {
  return value === "graph" || value === "outline";
}

export function readMindmapViewPreference(storage: PreferenceStorage | null | undefined): MindmapViewMode | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(MINDMAP_VIEW_PREFERENCE_KEY);
    return isMindmapViewMode(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeMindmapViewPreference(storage: PreferenceStorage | null | undefined, mode: MindmapViewMode): void {
  if (!storage) return;
  try {
    storage.setItem(MINDMAP_VIEW_PREFERENCE_KEY, mode);
  } catch {
    // Private mode or a full quota only loses persistence, never the view.
  }
}

/**
 * Saved preference first; otherwise the responsive default the component has
 * always used (Outline on compact widths, Graph elsewhere).
 */
export function resolveInitialMindmapView(
  storage: PreferenceStorage | null | undefined,
  compactViewport: boolean,
): MindmapViewMode {
  return readMindmapViewPreference(storage) ?? (compactViewport ? "outline" : "graph");
}
