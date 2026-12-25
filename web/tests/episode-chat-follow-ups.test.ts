import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping.
import { resolveEpisodeQuestion, canSubmitEpisodeQuestion } from "../app/dashboard/episodes/[id]/episode-chat-follow-ups.ts";

const messages = [{ role: "assistant", content: "正文。[1]\n\n你是否想了解： A) 为什么产能仍然较高？ B) 消费需求发生了哪些变化？" }];
test("A/B expands to the current questions, including lowercase and whitespace", () => {
  assert.equal(resolveEpisodeQuestion(" a ", messages), "为什么产能仍然较高？");
  assert.equal(resolveEpisodeQuestion("B", messages), "消费需求发生了哪些变化？");
  assert.equal(canSubmitEpisodeQuestion("b", messages), true);
  assert.equal(resolveEpisodeQuestion("另外一个问题", messages), "另外一个问题");
});
test("never reuses stale suggestions after an incomplete or suggestion-free reply", () => {
  assert.equal(resolveEpisodeQuestion("a", [...messages, { role: "assistant", content: "新回复" }]), "");
  assert.equal(resolveEpisodeQuestion("b", [{ ...messages[0], incomplete: true }]), "");
  assert.equal(canSubmitEpisodeQuestion("A", []), false);
  assert.equal(canSubmitEpisodeQuestion("C", messages), false);
});
test("resolves English and multiline pairs without truncating the answer", () => {
  assert.equal(resolveEpisodeQuestion("b", [{ role: "assistant", content: "Would you like to explore:\nA) Why did costs fall?\nB) What changed in demand?" }]), "What changed in demand?");
});

// @ts-expect-error Node type stripping.
import { episodeConversationContext } from "../app/dashboard/episodes/[id]/episode-chat-follow-ups.ts";
test("bounded context preserves original user text and long reply suggestions", () => {
  const reply = "开头" + "内容".repeat(900) + " A) 为什么？ B) 如何变化？";
  const context = episodeConversationContext([{role:"assistant",content:reply},{role:"user",content:"b"}]);
  assert.equal(context[1].content, "b");
  assert.ok(context[0].content.length <= 1200);
  assert.ok(context[0].content.endsWith("A) 为什么？ B) 如何变化？"));
  assert.ok(context[0].content.includes("中间内容省略"));
});
