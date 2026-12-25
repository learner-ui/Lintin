import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the TypeScript extension.
import { matchPlayerHotkey } from "../features/player/player-hotkey-match.ts";

const key = (value: string, overrides = {}) => ({ key: value, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, ...overrides });
test("only documented complete combinations match", () => {
  for (const [value, action] of [["k", "play"], ["j", "back"], ["l", "forward"], ["s", "sync"]]) {
    assert.equal(matchPlayerHotkey(key(value)), action);
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey", "repeat", "isComposing", "defaultPrevented"]) assert.equal(matchPlayerHotkey(key(value, { [modifier]: true })), null);
  }
  for (const [value, action] of [["C", "clip"], ["<", "slower"], [">", "faster"], ["?", "help"]]) {
    assert.equal(matchPlayerHotkey(key(value, { shiftKey: true })), action);
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "repeat", "isComposing", "defaultPrevented"]) assert.equal(matchPlayerHotkey(key(value, { shiftKey: true, [modifier]: true })), null);
  }
  for (const value of ["Enter", " ", "/", "ArrowUp", "ArrowDown", "Tab", "a", ",", ".", "?"]) assert.equal(matchPlayerHotkey(key(value)), null);
});
