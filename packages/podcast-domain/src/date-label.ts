export function dateLabel(value?: string | null, locale: "zh" | "en" = "zh"): string {
  if (!value) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}
