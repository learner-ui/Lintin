export type EpisodeView = "inbox" | "updates" | "stars" | "read" | "process" | "history" | "imports" | "uploads";
export type FilterValue = "all" | "ready";

export const PAGE_SIZE = 24;
export const EPISODE_VIEWS: EpisodeView[] = ["inbox", "updates", "stars", "read", "process", "history", "imports", "uploads"];
export const SEARCH_VIEWS = new Set<EpisodeView>(["stars", "read", "process", "imports", "uploads"]);
export const EPISODE_API_STATE: Record<EpisodeView, "inbox" | "updates" | "starred" | "read" | "process" | "history" | "imports" | "uploads"> = {
  inbox: "inbox",
  updates: "updates",
  stars: "starred",
  read: "read",
  process: "process",
  history: "history",
  imports: "imports",
  uploads: "uploads",
};

export function normalizeEpisodeTitle(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}
