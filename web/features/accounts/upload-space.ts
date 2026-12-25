export function formatSpace(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

/** "3 个月" / "3 months" for whole months, otherwise days. */
export function formatRetention(days: number, language: "zh" | "en"): string {
  const months = days % 30 === 0 ? days / 30 : null;
  if (language === "zh") return months ? `${months} 个月` : `${days} 天`;
  if (months) return months === 1 ? "1 month" : `${months} months`;
  return days === 1 ? "1 day" : `${days} days`;
}
