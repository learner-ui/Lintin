import { memo } from "react";
import type { PlayerEpisode } from "../features/player/player-types";

export const PlayerCover = memo(function PlayerCover({ current, className }: { current: PlayerEpisode; className?: string }) {
  if (current.imageUrl) {
    return (
      // RSS image hosts are user-provided and cannot be enumerated for next/image.
      // eslint-disable-next-line @next/next/no-img-element
      <img className={className} src={current.imageUrl} alt="" decoding="async" />
    );
  }
  return <span className={`mini-cover${className ? ` ${className}` : ""}`} aria-hidden="true" />;
}, (previous, next) => previous.current.imageUrl === next.current.imageUrl && previous.className === next.className);
