import type { PlayerMediaCommand } from "./player-types";

export function createNextYouTubeCommand(
  previousId: number,
  action: PlayerMediaCommand["action"],
  seconds?: number,
): PlayerMediaCommand {
  return { id: previousId + 1, action, seconds };
}
