/** Build-time Web deployment capability. Local Web and mobile default to full mode. */
export const betaReadOnly = process.env.NEXT_PUBLIC_PNLAB_BETA_READ_ONLY === "1";

export function assertBetaRequestAllowed(readOnly: boolean, method = "GET"): void {
  if (readOnly && !["GET", "HEAD"].includes(method.toUpperCase())) {
    throw new Error("只读 Beta 已关闭修改和 AI 调用。Read-only Beta: changes and AI calls are disabled.");
  }
}

export function betaPageAllowed(pathname: string): boolean {
  return /^\/dashboard\/(?:home|search|episodes(?:\/\d+)?|podcasts(?:\/\d+)?|clips|lists|trending\/(?:episodes|podcasts|latest)|collections(?:\/[A-Za-z0-9_-]+)?)$/.test(pathname);
}
