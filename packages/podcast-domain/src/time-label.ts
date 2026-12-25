export function timeLabel(value?: number | null): string {
  if (value == null || Number.isNaN(value)) return "--:--";
  const seconds = Math.max(0, Math.round(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** Queue timestamps use two-digit minutes below an hour, without changing other players. */
export function queueTimeLabel(value?: number | null): string {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.round(Number(value))) : 0;
  const minutes = Math.floor(seconds / 60);
  const tail = `${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${tail}` : tail;
}
