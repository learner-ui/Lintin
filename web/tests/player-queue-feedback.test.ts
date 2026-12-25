import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { beginPlayerQueueFeedback, leavePlayerQueueFeedback, PLAYER_QUEUE_FEEDBACK_EXIT_MS, PLAYER_QUEUE_FEEDBACK_HOLD_MS, PLAYER_QUEUE_FEEDBACK_REMOVE_MS, removePlayerQueueFeedback } from "../features/player/use-player-queue-feedback.ts";

test("models the measured hold, exit, and cleanup lifecycle", () => {
  const feedback = beginPlayerQueueFeedback({
    imageUrl: "https://example.test/cover.jpg",
    label: "Example podcast",
  }, 7);

  assert.deepEqual(feedback, {
    id: 7,
    imageUrl: "https://example.test/cover.jpg",
    label: "Example podcast",
    phase: "holding",
  });
  assert.deepEqual(leavePlayerQueueFeedback(feedback, 7), {
    ...feedback,
    phase: "leaving",
  });
  assert.equal(removePlayerQueueFeedback(feedback, 7), null);
  assert.equal(PLAYER_QUEUE_FEEDBACK_HOLD_MS, 200);
  assert.equal(PLAYER_QUEUE_FEEDBACK_EXIT_MS, 700);
  assert.equal(PLAYER_QUEUE_FEEDBACK_REMOVE_MS, 950);
});

test("ignores stale timers after a later queue action restarts the feedback", () => {
  const latest = beginPlayerQueueFeedback({ imageUrl: null, label: "Latest" }, 2);

  assert.strictEqual(leavePlayerQueueFeedback(latest, 1), latest);
  assert.strictEqual(removePlayerQueueFeedback(latest, 1), latest);
  assert.equal(leavePlayerQueueFeedback(latest, 2)?.phase, "leaving");
  assert.equal(removePlayerQueueFeedback(latest, 2), null);
});
