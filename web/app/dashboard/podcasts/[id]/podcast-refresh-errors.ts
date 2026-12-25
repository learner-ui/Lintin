export function presentCatalogRefreshError(
  raw: string | null | undefined,
  text: (zh: string, en: string) => string,
): string {
  const cleaned = String(raw || "").replace(/^post-processing failed:\s*/i, "").trim();
  if (!cleaned) {
    return text("拉取最新节目失败，请稍后重试。", "Could not fetch latest episodes. Please retry.");
  }
  const lower = cleaned.toLowerCase();
  if (
    lower.includes("rss parser failed")
    || lower.includes("syntax error")
    || lower.includes("<unknown>")
    || lower.includes("saxparseexception")
    || lower.includes("mismatched tag")
    || lower.includes("not well-formed")
  ) {
    return text(
      "播客源站暂时无法访问或订阅源格式异常，未能拉取最新节目；已有内容不受影响，请稍后重试。",
      "The podcast feed is temporarily unreachable or malformed. Existing episodes are preserved; please try again later.",
    );
  }
  if (
    lower.includes("timed out")
    || lower.includes("timeout")
    || lower.includes("502")
    || lower.includes("503")
    || lower.includes("504")
    || lower.includes("connection")
  ) {
    return text(
      "连接播客源站超时，未能拉取最新节目；已有内容不受影响，请稍后重试。",
      "Connecting to the podcast source timed out. Existing episodes are preserved; please retry later.",
    );
  }
  return cleaned;
}
