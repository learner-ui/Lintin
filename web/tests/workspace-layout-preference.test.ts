import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { readWorkspaceLayout, resolveWorkspaceLayout, WORKSPACE_LAYOUT_PREFERENCE_KEY, writeWorkspaceLayout } from "../features/workspace/workspace-layout-preference.ts";

test("a chosen layout survives a new episode and a fresh preference reader", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  for (const mode of ["transcript", "player", "content"] as const) {
    writeWorkspaceLayout(storage, mode);
    const restored = readWorkspaceLayout(storage);
    assert.equal(restored, mode);
    assert.equal(resolveWorkspaceLayout(null, restored!, true), mode);
  }
  assert.equal(values.size, 1);
  assert.ok(values.has(WORKSPACE_LAYOUT_PREFERENCE_KEY));
});

test("transcript entry overrides the saved player layout without changing responsive defaults", () => {
  assert.equal(resolveWorkspaceLayout("transcript", "player", true), "transcript");
  assert.equal(resolveWorkspaceLayout(null, "player", false), "content");
  assert.equal(resolveWorkspaceLayout(null, "transcript", false), "content");
  assert.equal(resolveWorkspaceLayout(null, "player", true), "player");
  assert.equal(resolveWorkspaceLayout("invalid", "player", true), "player");
  assert.equal(resolveWorkspaceLayout("content", "player", true), "content");
});

test("missing, corrupt and inaccessible storage keep a usable default", () => {
  assert.equal(readWorkspaceLayout(null), null);
  assert.equal(readWorkspaceLayout({ getItem: () => "invalid", setItem() {} }), null);
  const blocked = { getItem(): string { throw new Error("denied"); }, setItem() { throw new Error("quota"); } };
  assert.equal(readWorkspaceLayout(blocked), null);
  assert.doesNotThrow(() => writeWorkspaceLayout(blocked, "player"));
});

test("unprocessed episodes and mobile constrain explicit URLs without erasing preference", () => {
  for (const mode of ["transcript", "player"] as const) {
    assert.equal(resolveWorkspaceLayout(mode, mode, false, true), "content");
    assert.equal(resolveWorkspaceLayout(mode, mode, true, false), "content");
    assert.equal(resolveWorkspaceLayout(null, mode, true, undefined), mode);
    assert.equal(resolveWorkspaceLayout(null, mode, true, true), mode);
  }
});
