export type ListResourceKind = "episodes" | "podcasts" | "clips";

export function parseListKind(value: unknown): ListResourceKind | undefined {
  return value === "episodes" || value === "podcasts" || value === "clips" ? value : undefined;
}

/** Stored typed lists are authoritative; old mixed lists use an explicit view. */
export function resolveListKind(stored: unknown, requested?: unknown): ListResourceKind {
  return parseListKind(stored) ?? parseListKind(requested) ?? "episodes";
}

export function listDetailHref(id: number, kind: ListResourceKind): string {
  return `/dashboard/lists/${id}?kind=${kind}`;
}
