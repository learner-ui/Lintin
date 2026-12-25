type TimedSelection = { start_seconds: number; end_seconds: number };
/** Explicit selections stay exact. Contextual cuts use the audited server planner. */
export function transcriptClipRange(selected: TimedSelection) {
  return { start_seconds: selected.start_seconds, end_seconds: Math.max(selected.end_seconds, selected.start_seconds + .5) };
}
