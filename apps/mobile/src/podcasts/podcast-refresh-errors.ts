export type PodcastRefreshTextFn = (zh: string, en: string) => string;

const defaultText: PodcastRefreshTextFn = zh => zh;

function stripInternalRefreshPrefixes(raw: string): string {
  let cleaned = raw.trim();
  const prefixPattern = /^(?:post-processing failed|catalog refresh failed|refresh failed|error)\s*:\s*/i;
  while (prefixPattern.test(cleaned)) {
    cleaned = cleaned.replace(prefixPattern, '').trim();
  }
  return cleaned;
}

export function presentCatalogRefreshError(
  message: string | null | undefined,
  text: PodcastRefreshTextFn = defaultText,
  fallbackZh = '拉取最新节目失败，请重试。',
  fallbackEn = 'Could not fetch latest episodes. Please retry.',
): string {
  const cleaned = stripInternalRefreshPrefixes(message ?? '');
  if (!cleaned) {
    return text(fallbackZh, fallbackEn);
  }

  if (
    /rss parser failed|xml\.etree|parseerror|syntax error|not well-formed|mismatched tag|invalid token|undefined entity|<unknown>:\d+:\d+|<!doctype html|<html\b/i.test(cleaned)
  ) {
    return text(
      '播客源站返回了异常格式，暂时无法拉取最新节目，请稍后重试。',
      'The podcast feed returned an invalid format. Could not fetch latest episodes; please try again later.',
    );
  }

  if (
    /\bhttp\s*(?:401|403|404|410|429|5\d\d)\b|client error|server error|feedunavailable|forbidden|service unavailable|bad gateway|gateway timeout/i.test(cleaned)
  ) {
    return text(
      '播客源站暂时无法访问，未能拉取最新节目，请稍后重试。',
      'The podcast source is temporarily unavailable. Could not fetch latest episodes; please try again later.',
    );
  }

  if (
    /timed?\s*out|timeout|connect(?:ion)?\s*(?:error|refused|reset|aborted)|network\s*(?:error|lost)|name or service not known|nodename nor servname|certificate|ssl|fetch failed/i.test(cleaned)
  ) {
    return text(
      '连接播客源站超时，请检查网络或稍后重试。',
      'Timed out connecting to the podcast source. Please check your connection or try again later.',
    );
  }

  if (
    /traceback \(most recent|subprocess|command '\[|<unknown>|exception:/i.test(cleaned)
  ) {
    return text(fallbackZh, fallbackEn);
  }

  return cleaned;
}
