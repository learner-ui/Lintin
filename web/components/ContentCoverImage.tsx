"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { coverSource } from "../../packages/podcast-domain/src/cover-source";

type ContentCoverImageProps = {
  src?: string | null;
  fallbackSrc?: string | null;
  alt?: string;
  className?: string;
  fallback: ReactNode;
};

function youtubeFallback(source: string) {
  const match = source.match(/\/vi(?:_webp)?\/([^/]+)\//i);
  return match ? `https://i.ytimg.com/vi/${match[1]}/hqdefault.jpg` : null;
}

function preferredSource(source: string) {
  source = coverSource(source)!;
  if (/\/maxresdefault\.(?:webp|jpe?g)(?:\?|$)/i.test(source)) {
    return youtubeFallback(source) || source;
  }
  return source;
}

export function ContentCoverImage(props: ContentCoverImageProps) {
  const sources = [...new Set([props.src, props.fallbackSrc].filter((src): src is string => Boolean(src)).map(preferredSource))];
  return <RecoveringCover key={JSON.stringify(sources)} {...props} sources={sources} />;
}

function RecoveringCover({ sources, alt = "", className, fallback }: ContentCoverImageProps & { sources: string[] }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const recoveries = useRef(0);
  const candidate = sources[Math.floor(attempt / 3)];

  useEffect(() => {
    if (!failed || !candidate) return;
    if (attempt + 1 < sources.length * 3) {
      const timer = setTimeout(() => { setAttempt(attempt + 1); setFailed(false); }, [1000, 4000, 0][attempt % 3]);
      return () => clearTimeout(timer);
    }
    // Offline/temporary CDN failures are recoverable when connectivity returns. Bounded per mount;
    // never rewrite signed URLs or retry on every render/player clock tick.
    const failedAt = Date.now();
    const retry = (event: Event) => {
      if (recoveries.current >= 2 || document.visibilityState === "hidden") return;
      if (event.type !== "online" && Date.now() - failedAt < 60_000) return;
      recoveries.current += 1; setAttempt(0); setFailed(false);
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => { window.removeEventListener("online", retry); document.removeEventListener("visibilitychange", retry); };
  }, [attempt, candidate, failed, sources.length]);

  if (failed || !candidate) return fallback;

  return (
    <img
      key={attempt}
      src={candidate}
      alt={alt}
      className={className}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
