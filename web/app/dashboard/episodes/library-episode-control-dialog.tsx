"use client";
import Link from "../../../features/accounts/episode-link";
import { EpisodeExportDialog } from "./[id]/episode-export-dialog";
import { LibraryEpisodeControlSurface, type LibraryEpisodeControlProps } from "./library-episode-control-surface";

export function LibraryEpisodeControlDialog(props: LibraryEpisodeControlProps) {
  return <LibraryEpisodeControlSurface {...props} Link={Link} renderExport={(state, onClose) =>
    <EpisodeExportDialog state={state} episodeId={props.episode.id} episodeTitle={props.episode.title} text={props.text} onClose={onClose} printInWorkspace={false} />} />;
}
