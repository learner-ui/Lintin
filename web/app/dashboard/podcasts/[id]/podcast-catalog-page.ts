/** Keep the existing title-only/Ready semantics across the entire catalog. */
export type CatalogRow = { id: number; title: string; transcript_status?: string | null };
export type CatalogCursor<T> = { offset: number; pending: T[]; exhausted: boolean };
export const CATALOG_PAGE_SIZE = 20;
export function emptyCatalogCursor<T = CatalogRow>(): CatalogCursor<T> {
  return { offset: 0, pending: [], exhausted: false };
}
export function normalizeCatalogQuery(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

export async function readCatalogPage<T extends CatalogRow>(
  cursor: CatalogCursor<T>,
  fetchBatch: (offset: number, limit: number) => Promise<T[]>,
  signal: AbortSignal,
  query: string,
  readyOnly: boolean,
) {
  // Look ahead by one matching row: exact page multiples don't show a false loader.
  const next = { ...cursor, pending: [...cursor.pending] };
  const normalized = normalizeCatalogQuery(query);
  while (next.pending.length <= CATALOG_PAGE_SIZE && !next.exhausted) {
    signal.throwIfAborted();
    const batch = await fetchBatch(next.offset, CATALOG_PAGE_SIZE + 1);
    signal.throwIfAborted();
    next.offset += batch.length;
    next.exhausted = batch.length < CATALOG_PAGE_SIZE + 1;
    next.pending.push(...batch.filter(row => normalizeCatalogQuery(row.title).includes(normalized)
      && (!readyOnly || row.transcript_status === "succeeded")));
  }
  const rows = next.pending.splice(0, CATALOG_PAGE_SIZE);
  return { rows, cursor: next, hasMore: next.pending.length > 0 || !next.exhausted };
}

/** A remote channel page can fill holes above the old offset (search results are sparse).
 * Re-read the visible window in source order, retaining its size and cancellation boundary. */
export async function readExpandedCatalogWindow<T extends CatalogRow>(
  readPage: (cursor: CatalogCursor<T>, signal: AbortSignal) => Promise<{ rows: T[]; cursor: CatalogCursor<T>; hasMore: boolean }>,
  minimumRows: number,
  signal: AbortSignal,
) {
  let page = await readPage(emptyCatalogCursor<T>(), signal);
  const rows = [...page.rows];
  while (page.hasMore && rows.length < minimumRows) {
    signal.throwIfAborted();
    page = await readPage(page.cursor, signal);
    rows.push(...page.rows);
  }
  signal.throwIfAborted();
  return { ...page, rows };
}
