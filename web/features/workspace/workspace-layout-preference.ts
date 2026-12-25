export type WorkspaceMode = "content" | "transcript" | "player";

export const WORKSPACE_LAYOUT_PREFERENCE_KEY = "pnlab-workspace-layout";
export const WORKSPACE_DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function isWorkspaceMode(value: unknown): value is WorkspaceMode {
  return value === "content" || value === "transcript" || value === "player";
}

export function readWorkspaceLayout(storage?: PreferenceStorage | null): WorkspaceMode | null {
  try {
    const value = storage?.getItem(WORKSPACE_LAYOUT_PREFERENCE_KEY);
    return isWorkspaceMode(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeWorkspaceLayout(storage: PreferenceStorage | null, mode: WorkspaceMode): void {
  try {
    storage?.setItem(WORKSPACE_LAYOUT_PREFERENCE_KEY, mode);
  } catch {
    // A denied/full store only loses persistence; the session preference survives.
  }
}

export function resolveWorkspaceLayout(
  requested: string | null,
  preference: WorkspaceMode,
  desktop: boolean,
  workspaceReady?: boolean,
): WorkspaceMode {
  // Eligibility and viewport constrain explicit URLs as well as preferences.
  // Unknown eligibility preserves the intended column while metadata loads.
  if (!desktop || workspaceReady === false) return "content";
  if (isWorkspaceMode(requested)) return requested;
  return preference;
}
