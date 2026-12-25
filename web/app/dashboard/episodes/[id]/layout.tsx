import type { ReactNode } from "react";
import "../../../episode-unprocessed.css";
import "../../../episode-workspace-loading.css";
import "../../../episode-transcript.css";
import "../../../episode-chat.css";
import "./episode-translation-display.css";
import "./episode-reading-size.css";

export default function EpisodeDetailLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return children;
}
