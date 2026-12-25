import type { LibraryClip } from "../library-clip-types";

/** Transport-neutral Clip detail shared by the Web HTTP hook and the iOS native client. */
export type ClipDetailData = LibraryClip & {
  podcast_id: number;
  source_layer: string;
  summary_status?: string;
  paragraph_ids?: (string | null)[];
  sentences: Array<{ id?: string | number; text: string; speaker?: string | null; start_seconds: number; end_seconds: number }>;
  summary: { title: string; points: string[] } | null;
};
