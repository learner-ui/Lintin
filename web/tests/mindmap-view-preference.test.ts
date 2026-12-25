import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { MINDMAP_VIEW_PREFERENCE_KEY, readMindmapViewPreference, resolveInitialMindmapView, writeMindmapViewPreference } from "../features/mindmap/mindmap-view-preference.ts";

function fakeStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
}

test("the saved choice wins over the responsive default on every viewport", () => {
  const storage = fakeStorage({ [MINDMAP_VIEW_PREFERENCE_KEY]: "outline" });
  assert.equal(resolveInitialMindmapView(storage, false), "outline");
  assert.equal(resolveInitialMindmapView(storage, true), "outline");
  storage.setItem(MINDMAP_VIEW_PREFERENCE_KEY, "graph");
  assert.equal(resolveInitialMindmapView(storage, true), "graph");
});

test("without a saved choice the responsive default applies", () => {
  const storage = fakeStorage();
  assert.equal(resolveInitialMindmapView(storage, false), "graph");
  assert.equal(resolveInitialMindmapView(storage, true), "outline");
  assert.equal(resolveInitialMindmapView(null, true), "outline");
});

test("unrecognised or corrupted values are ignored rather than trusted", () => {
  const storage = fakeStorage({ [MINDMAP_VIEW_PREFERENCE_KEY]: "tree" });
  assert.equal(readMindmapViewPreference(storage), null);
  assert.equal(resolveInitialMindmapView(storage, false), "graph");
});

test("writing persists exactly the chosen mode under the single global key", () => {
  const storage = fakeStorage();
  writeMindmapViewPreference(storage, "outline");
  assert.deepEqual([...storage.store.entries()], [[MINDMAP_VIEW_PREFERENCE_KEY, "outline"]]);
  writeMindmapViewPreference(storage, "graph");
  assert.equal(readMindmapViewPreference(storage), "graph");
});

test("a throwing storage (private mode, quota) degrades to the default without throwing", () => {
  const broken = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("quota"); },
  };
  assert.equal(readMindmapViewPreference(broken), null);
  assert.doesNotThrow(() => writeMindmapViewPreference(broken, "outline"));
  assert.equal(resolveInitialMindmapView(broken, false), "graph");
});
