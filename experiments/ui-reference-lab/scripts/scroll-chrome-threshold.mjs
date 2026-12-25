const DEFAULT_THRESHOLD_OFFSET = 2;

export function planStickyThresholdProbe({
  maxScrollTop,
  stickyRectY,
  stickyTop,
  thresholdOffset = DEFAULT_THRESHOLD_OFFSET,
}) {
  if (![maxScrollTop, stickyRectY, stickyTop, thresholdOffset].every(Number.isFinite) || thresholdOffset < 0) {
    return null;
  }

  const availableScrollTop = Math.max(0, maxScrollTop);
  const stickyThreshold = Math.max(0, Math.round(stickyRectY - stickyTop));
  const beforeScrollTop = Math.max(0, stickyThreshold - thresholdOffset);
  const afterScrollTop = stickyThreshold + thresholdOffset;

  return {
    afterScrollTop,
    beforeScrollTop,
    maxScrollTop: availableScrollTop,
    reachable: availableScrollTop >= afterScrollTop,
    stickyThreshold,
  };
}
