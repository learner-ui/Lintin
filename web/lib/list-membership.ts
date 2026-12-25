export type ListResourceKind = "episodes" | "podcasts" | "clips";

/** Legacy lists without a kind retain their existing mixed-resource contract. */
export function listsForResource<T extends { kind?: ListResourceKind | null }>(lists: T[], kind: ListResourceKind): T[] {
  return lists.filter(list => !list.kind || list.kind === kind);
}
