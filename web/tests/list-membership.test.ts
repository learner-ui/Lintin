import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Node's type-stripping runner needs the explicit extension.
import { listsForResource, type ListResourceKind } from "../lib/list-membership.ts";

test("membership choices preserve legacy lists and exclude other resource types", () => {
  const lists = Object.freeze([
    { id: 1, kind: "episodes" as const }, { id: 2, kind: "podcasts" as const },
    { id: 3, kind: "clips" as const }, { id: 4, kind: null }, { id: 5 },
  ]);
  for (const [index, kind] of (["episodes", "podcasts", "clips"] as ListResourceKind[]).entries()) {
    const result = listsForResource([...lists], kind);
    assert.deepEqual(result.map(item => item.id), [index + 1, 4, 5]);
    assert.equal(result[0], lists[index]);
  }
  assert.equal(lists.length, 5);
});
