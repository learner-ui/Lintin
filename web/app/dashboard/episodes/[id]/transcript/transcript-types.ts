export type TranscriptSentence = {
  id: number;
  paragraph_id?: string | null;
  start_seconds: number;
  end_seconds: number;
  text: string;
  speaker?: string | null;
  kind: "heading" | "sentence";
  source: "transcript_corrected" | "transcript_raw";
};

export type TranscriptLocateTarget = {
  seconds: number;
  requestId: number;
};
