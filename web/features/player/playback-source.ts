/** iPhone/iPad background transitions can stall after metadata on redirected
 * publisher media. Use the existing same-origin Range stream for those devices. */
export function requiresSameOriginPlayback(needsGain: boolean, userAgent: string, platform: string, touchPoints: number): boolean {
  return needsGain || /iPhone|iPad|iPod/.test(userAgent) || (platform === "MacIntel" && touchPoints > 1);
}
