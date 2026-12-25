import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import styles from "./clip-share.module.css";

export type ShareClip = {
  title: string; episode_title: string; podcast_title: string;
  episode_image_url?: string | null; podcast_image_url?: string | null;
  start_seconds: number; end_seconds: number;
  summary: { title: string; points: string[] } | null;
  sentences: Array<{ text: string; speaker?: string | null }>;
};

export function ClipShareCard({ clip }: { clip: ShareClip }) {
  const image = clip.episode_image_url || clip.podcast_image_url;
  return <article className={styles.card}>
    <header>{image ? <img src={image} alt="" /> : <span className={styles.cover}>聆</span>}<div><h3>{clip.episode_title}</h3><p>{clip.podcast_title}</p><small>{timeLabel(clip.start_seconds).padStart(5, "0")}-{timeLabel(clip.end_seconds).padStart(5, "0")}</small></div></header>
    <section><h4>{clip.summary?.title || clip.title}</h4>{clip.summary ? <ol>{clip.summary.points.map((point, index) => <li key={index}>{point}</li>)}</ol> : clip.sentences.map((sentence, index) => <p key={index}>{sentence.speaker ? `${sentence.speaker}: ` : ""}{sentence.text}</p>)}</section>
    <footer><strong>聆听 · Lintin</strong></footer>
  </article>;
}
