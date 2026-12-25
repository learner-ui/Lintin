export type ImportVisibility = "private" | "public";
export type ImportStep = "visibility" | "confirm" | "progress" | "success" | "failed";
export type ImportJob = {
  job_id: string;
  status: string;
  error_message?: string | null;
  result_episode_id?: number | null;
  result_podcast_id?: number | null;
};
export type ImportFlowController = {
  step: ImportStep;
  setStep: (step: ImportStep) => void;
  job: ImportJob | null;
  error: string;
  launch: (visibility: ImportVisibility) => Promise<void>;
  retry: () => void;
};
