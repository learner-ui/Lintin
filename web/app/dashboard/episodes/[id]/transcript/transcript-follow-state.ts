export function shouldShowTranscriptFollowLocator(
  hasActiveSentence: boolean,
  followPlayback: boolean,
): boolean {
  return hasActiveSentence && !followPlayback;
}
