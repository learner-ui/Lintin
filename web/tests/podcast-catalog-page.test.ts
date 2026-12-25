import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { emptyCatalogCursor, readCatalogPage, readExpandedCatalogWindow } from "../app/dashboard/podcasts/[id]/podcast-catalog-page.ts";

const rows = Array.from({ length: 63 }, (_, id) => ({ id, title: `节目 ${id}`, transcript_status: id % 3 === 0 ? "succeeded" : "missing" }));
test("remote backfill rebuilds sparse windows in source order and preserves large visible windows", async () => {
  const read = (cursor: ReturnType<typeof emptyCatalogCursor<(typeof rows)[number]>>, signal: AbortSignal) =>
    readCatalogPage(cursor, async (offset, limit) => rows.slice(offset, offset + limit), signal, "", false);
  for (const size of [22, 60, 80]) {
    const result = await readExpandedCatalogWindow(read, size, new AbortController().signal);
    assert.deepEqual(result.rows.map(row => row.id), rows.slice(0, Math.min(63, Math.ceil(size / 20) * 20)).map(row => row.id));
  }
  const controller = new AbortController();
  await assert.rejects(readExpandedCatalogWindow<(typeof rows)[number]>(async (cursor, signal) => {
    const page = await read(cursor, signal); controller.abort(); return page;
  }, 60, controller.signal), { name: "AbortError" });
});
test("pages retain lookahead, exhaust exactly and never mutate the input cursor", async () => {
  for (const count of [0, 18, 20, 21, 40, 63]) {
    let cursor = emptyCatalogCursor<(typeof rows)[number]>();
    const found: number[] = [];
    let more = true;
    while (more) {
      const before = structuredClone(cursor);
      const page = await readCatalogPage(cursor, async (offset, limit) => rows.slice(0, count).slice(offset, offset + limit), new AbortController().signal, "", false);
      assert.deepEqual(cursor, before);
      found.push(...page.rows.map(row => row.id));
      assert.ok(page.rows.length <= 20);
      more = page.hasMore;
      cursor = page.cursor;
    }
    assert.deepEqual(found, rows.slice(0, count).map(row => row.id));
  }
});
test("search and ready filter scan beyond the loaded page, including empty batches", async () => {
  const fetch = async (offset: number, limit: number) => rows.slice(offset, offset + limit);
  const result = await readCatalogPage(emptyCatalogCursor(), fetch, new AbortController().signal, "节目 ６０", true);
  assert.deepEqual(result.rows.map(row => row.id), [60]);
  assert.equal(result.hasMore, false);
  const empty = await readCatalogPage(emptyCatalogCursor(), fetch, new AbortController().signal, "absent", false);
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.hasMore, false);
});
test("failure and cancellation cannot consume the cursor, retry uses same offset", async () => {
  const cursor = { offset: 21, pending: [rows[20]], exhausted: false };
  await assert.rejects(readCatalogPage(cursor, async () => { throw Error("offline"); }, new AbortController().signal, "", false), /offline/);
  assert.equal(cursor.offset, 21);
  assert.equal(cursor.pending.length, 1);
  const controller = new AbortController();
  await assert.rejects(readCatalogPage(cursor, async () => { controller.abort(); return rows.slice(21, 42); }, controller.signal, "", false), { name: "AbortError" });
  const retried = await readCatalogPage(cursor, async (offset, limit) => rows.slice(offset, offset + limit), new AbortController().signal, "", false);
  assert.deepEqual(retried.rows.map(row => row.id), rows.slice(20, 40).map(row => row.id));
});
