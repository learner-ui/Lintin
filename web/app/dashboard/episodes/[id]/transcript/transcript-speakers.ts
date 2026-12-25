export const SPEAKER_AVATAR_COLORS = ["#FFAD08", "#EDD75A", "#73B06F", "#0C8F8F", "#405059"];

export type SpeakerNames = Record<string, { display_name: string; source: string; evidence: string }>;

export type EpisodeSpeakerNames = {
  episode_id: number;
  speakers: SpeakerNames;
};

export function transcriptSpeakerLabel(value?: string | null, names: SpeakerNames = {}) {
  const raw = value?.trim() || "";
  if (!raw || /^(?:unknown(?: speaker)?|未知说话人|未知讲话人)$/i.test(raw)) return "Unknown Speaker";
  const resolved = names[raw]?.display_name?.trim();
  if (resolved) return resolved;
  // Canonical provider IDs are zero based; already formatted labels are not.
  const providerId = /^speaker[_-]?(\d+)$/i.exec(raw);
  if (providerId) return `Speaker ${Number(providerId[1]) + 1}`;
  const label = /^speaker\s+(\d+)$/i.exec(raw);
  if (label) return `Speaker ${Number(label[1])}`;
  if (/^[A-Z]$/.test(raw)) return `Speaker ${raw.charCodeAt(0) - 64}`;
  if (/^\d+$/.test(raw)) return `Speaker ${Number(raw) || 1}`;
  return raw.replaceAll("_", " ");
}

export function transcriptSpeakerTone(displayName: string) {
  // Same UTF-16 name hash as the open-source avatar generator. Ring and face
  // use independent palettes; neither depends on episode ID or turn order.
  let hash = 0;
  for (let index = 0; index < displayName.length; index += 1) {
    hash = (hash * 31 + displayName.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 7;
}
