/** BBC RSS still advertises HTTP artwork; its image CDN supports HTTPS.
 * Upgrade only this verified origin/path, preserving the complete resource URL.
 * Other HTTP hosts (including local media) and signed queries stay untouched.
 */
export function coverSource(source?: string | null): string | undefined {
  if (!source) return undefined;
  return /^http:\/\/ichef\.bbci\.co\.uk\/images\/ic\//i.test(source)
    ? `https:${source.slice(5)}` : source;
}
