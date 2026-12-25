type EpisodeText = (zh: string, en: string) => string;

export function presentProcessingError(message: string | null | undefined, text: EpisodeText) {
  const detail = message || "";
  if (/Invalid transcript cleanup output|Transcript cleanup must return/i.test(detail)) {
    return text("AI 校订结果格式异常，原始转录已保留。可以仅重试 AI 处理。", "The AI cleanup output was invalid. The original transcript is preserved; retry AI processing only.");
  }
  if (/WRONG_VERSION_NUMBER|CERTIFICATE_VERIFY_FAILED|certificate verify failed/i.test(detail)) {
    return text("模型服务的协议或证书有问题，请检查 Developer 中的 HTTP/HTTPS 地址。", "The model endpoint has a protocol or certificate error. Check its HTTP/HTTPS address in Developer settings.");
  }
  if (/\b(401|403)\b|unauthorized|invalid api key/i.test(detail)) {
    return text("模型服务拒绝访问，请检查 API Key 和模型权限后重试。", "The model service denied access. Check the API key and model permissions before retrying.");
  }
  if (/\b429\b/.test(detail)) return text("模型服务限流，请稍后重试。已有内容已保留。", "The model service is rate-limited. Retry later; existing content is preserved.");
  if (detail.startsWith("AssemblyAI") && detail.includes("invalid transcript response")) {
    return text("转录结果整理失败。请重试以恢复已保存的结果。", "The transcript could not be finalized. Try again to recover the saved result.");
  }
  if (detail.includes("submission outcome is unknown")) {
    return text("暂时无法确认转录任务状态，已停止重复提交。请先检查已有任务。", "The transcription status is uncertain. Submission was stopped to avoid duplicates; check the existing task first.");
  }
  if (detail.includes("request outcome is unknown after transport failure")) {
    return text("第三方处理连接中断，本次未能确认完成。为避免重复计费，系统没有自动重传；请重新确认后再试。", "The third-party connection was interrupted and completion could not be confirmed. To avoid duplicate charges, the request was not resent automatically; confirm again to retry.");
  }
  if (detail.includes("connection failed before submission")) {
    return text("暂时无法连接第三方处理服务，本次没有提交音频，也不会产生重复请求；请稍后重试。", "The third-party processing service could not be reached. No audio was submitted and no duplicate request was made; try again later.");
  }
  return detail || text("逐字稿生成失败，请重新确认后再试。", "Transcript generation failed. Confirm again to retry.");
}
