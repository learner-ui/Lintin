import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { MediaVolume } from "./media-volume";

export function usePlayerVolume(audioRef: RefObject<HTMLAudioElement | null>, clipRef: RefObject<HTMLAudioElement | null>,
  onError: (message: string) => void) {
  const control = useRef<MediaVolume | null>(null);
  const version = useRef(0);
  const [volume, setVolume] = useState(1);
  const [needsGain, setNeedsGain] = useState(false);
  useEffect(() => {
    if (!audioRef.current || !clipRef.current) return;
    const engine = new MediaVolume([audioRef.current, clipRef.current]);
    const elements = [audioRef.current, clipRef.current];
    const resume = () => { void engine.resume().catch(() => onError("音频输出未能恢复，请再次点击播放。")); };
    elements.forEach(audio => audio.addEventListener("play", resume));
    control.current = engine;
    setNeedsGain(engine.needsGain);
    return () => {
      elements.forEach(audio => audio.removeEventListener("play", resume));
      control.current = null; engine.dispose();
    };
  }, [audioRef, clipRef, onError]);
  const changeVolume = useCallback((next: number) => {
    const id = ++version.current;
    const engine = control.current;
    void engine?.set(next).then(() => {
      if (engine === control.current && id === version.current) setVolume(next);
    }).catch(() => onError("暂时无法调整音量，请再次点击音量设置。"));
  }, [onError]);
  const preparePlayback = useCallback(() => {
    void control.current?.resume().catch(() => onError("音频输出未能恢复，请再次点击播放。"));
  }, [onError]);
  const outputStatus = useCallback(() => control.current?.outputStatus() ?? {
    contextState: "none", sessionType: "unsupported", sessionState: "unsupported",
  }, []);
  return { volume, changeVolume, needsGain, preparePlayback, outputStatus };
}
