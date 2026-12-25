"use client";

import { exportUrl } from "../../../../lib/api";
import { EpisodeExportDialogSurface, type EpisodeExportPort } from "./episode-export-dialog-surface";

type Props = Omit<Parameters<typeof EpisodeExportDialogSurface>[0], "port">;

/** Web delivery: the export API response is downloaded; PDF prints the open workspace. */
const webExport: EpisodeExportPort = {
  async exportFile(episodeId, kind) {
    const response = await fetch(exportUrl(episodeId, kind), { cache: "no-store" });
    if (!response.ok) {
      let detail = await response.text();
      try {
        const payload = JSON.parse(detail) as { detail?: string };
        detail = payload.detail || detail;
      } catch {
        // A plain upstream response is already useful.
      }
      throw new Error(detail || `HTTP ${response.status}`);
    }
    const blobUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/)?.[1] || `episode-${episodeId}.${kind === "markdown" ? "md" : kind}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(blobUrl);
    return "downloaded";
  },
  print: () => window.print(),
};

export function EpisodeExportDialog(props: Props) {
  return <EpisodeExportDialogSurface {...props} port={webExport} />;
}
