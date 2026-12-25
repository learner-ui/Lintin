type PopularItem = { id: number; source_provider?: string | null };

/** Home previews retain source order within each rail; the index keeps its full ranking. */
export function homePopularEpisodes<T extends PopularItem>(items: readonly T[]) {
  const seen = new Set<number>();
  const audio: T[] = [], video: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const target = item.source_provider?.toLowerCase().includes('youtube') ? video : audio;
    if (target.length < (target === video ? 4 : 8)) target.push(item);
  }
  return { audio, video };
}
