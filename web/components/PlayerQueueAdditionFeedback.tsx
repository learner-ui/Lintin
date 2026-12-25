"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PlayerQueueFeedback } from "../features/player/player-types";

type FeedbackPosition = {
  left: number;
  top: number;
};

function samePosition(current: FeedbackPosition | null, next: FeedbackPosition) {
  return current
    && Math.abs(current.left - next.left) < 0.25
    && Math.abs(current.top - next.top) < 0.25;
}

export function PlayerQueueAdditionFeedback({ feedback }: { feedback: PlayerQueueFeedback }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<FeedbackPosition | null>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;

    const updatePosition = () => {
      const rect = anchor.getBoundingClientRect();
      const next = { left: rect.left, top: rect.top };
      setPosition((current) => samePosition(current, next) ? current : next);
    };
    const playerSurface = anchor.closest(".global-player, .expanded-player");
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updatePosition);
    const visualViewport = window.visualViewport;

    updatePosition();
    resizeObserver?.observe(anchor);
    if (playerSurface instanceof HTMLElement) resizeObserver?.observe(playerSurface);
    window.addEventListener("resize", updatePosition);
    visualViewport?.addEventListener("resize", updatePosition);
    visualViewport?.addEventListener("scroll", updatePosition);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updatePosition);
      visualViewport?.removeEventListener("resize", updatePosition);
      visualViewport?.removeEventListener("scroll", updatePosition);
    };
  }, [feedback.id]);

  const visual = position && typeof document !== "undefined" ? createPortal(
    <span
      className="player-queue-addition-feedback"
      data-player-queue-feedback
      data-state={feedback.phase}
      aria-hidden="true"
      style={{ left: position.left, top: position.top }}
    >
      {feedback.imageUrl ? (
        // RSS image hosts are user-provided and cannot be enumerated for next/image.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={feedback.imageUrl} alt="" />
      ) : (
        <span className="mini-cover" aria-hidden="true" />
      )}
    </span>,
    document.body,
  ) : null;

  return (
    <>
      <span
        ref={anchorRef}
        className="player-queue-addition-feedback-anchor"
        data-player-queue-feedback-anchor
        aria-hidden="true"
      />
      {visual}
    </>
  );
}
