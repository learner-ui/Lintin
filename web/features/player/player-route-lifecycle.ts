const EPISODE_DETAIL_PATHNAME = /^\/dashboard\/episodes\/[1-9]\d*\/?$/;

export const PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY = "(min-width: 1024px)";

type PlayerTranscriptDestinationOptions = {
  currentHref: string;
  episodeId: number;
  seconds: number;
  useSplitLayout: boolean;
};

export function isEpisodeDetailPathname(pathname: string) {
  return EPISODE_DETAIL_PATHNAME.test(pathname);
}

export function shouldCollapsePlayerOnEpisodeEntry(
  previousPathname: string | null,
  pathname: string,
) {
  if (!previousPathname || previousPathname === pathname) return false;
  return !isEpisodeDetailPathname(previousPathname)
    && isEpisodeDetailPathname(pathname);
}

export function buildPlayerTranscriptDestination({
  currentHref,
  episodeId,
  seconds,
  useSplitLayout,
}: PlayerTranscriptDestinationOptions) {
  const url = new URL(currentHref);
  url.pathname = `/dashboard/episodes/${episodeId}`;
  if (useSplitLayout) {
    url.searchParams.set("layout", "transcript");
    if (url.searchParams.get("tab") === "transcript") {
      url.searchParams.delete("tab");
    }
  } else {
    url.searchParams.delete("layout");
    url.searchParams.set("tab", "transcript");
  }
  if (Number.isFinite(seconds) && seconds > 0) {
    url.searchParams.set("locate", String(seconds));
  } else {
    url.searchParams.delete("locate");
  }
  url.searchParams.delete("t");
  return `${url.pathname}${url.search}`;
}
