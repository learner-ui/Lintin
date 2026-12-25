"use client";

import { useBackdropDismiss } from "./use-backdrop-dismiss";

import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";
import "./home-supported-sources.css";

type HomeSupportedSourcesDialogProps = {
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
};

export function HomeSupportedSourcesDialog({ onClose, triggerRef }: HomeSupportedSourcesDialogProps) {
  const { text } = useLanguage();
  const backdropDismiss = useBackdropDismiss(() => close(), true);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  function close() {
    onClose();
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      closeRef.current?.focus();
    }
  }

  return <div
    className="modal-backdrop home-source-dialog-backdrop"
    role="presentation"
    {...backdropDismiss}
    onKeyDown={handleKeyDown}
  >
    <section
      className="modal-card home-source-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="home-source-dialog-title"
    >
      <h2 id="home-source-dialog-title">{text("支持的导入来源", "Supported Import Sources")}</h2>
      <ul className="home-source-dialog-body">
        <li className="home-source-heading is-youtube">
          <span className="home-source-youtube-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.2c-1.9-.5-9.4-.5-9.4-.5s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8A3 3 0 0 0 2.6 20c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.2C24 15.9 24 12 24 12s0-3.9-.5-5.8Z"/><path className="home-source-youtube-play" d="m9.5 15.6 6.3-3.6-6.3-3.6v7.2Z"/></svg></span>
          <span>YouTube</span>
        </li>
        <li>{text("频道：", "Channel:")}</li>
        <li className="home-source-url">https://youtube.com/channel/&#123;channel-id&#125;</li>
        <li className="home-source-url">https://youtube.com/@&#123;channel-name&#125;</li>
        <li>{text("视频：", "Video:")}</li>
        <li className="home-source-url">https://youtube.com/watch?v=&#123;video-id&#125;</li>
        <li className="home-source-url">https://youtu.be/&#123;video-id&#125;</li>

        <li className="home-source-heading">
          <span className="home-source-xyz-mark" aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="5.2" /><ellipse cx="10" cy="10" rx="8" ry="3.25" transform="rotate(-32 10 10)" /></svg></span>
          <span>{text("小宇宙", "Xiaoyuzhou")}</span>
        </li>
        <li>{text("播客：", "Podcast:")}</li>
        <li className="home-source-url">https://xiaoyuzhoufm.com/podcast/&#123;podcast-id&#125;</li>
        <li>{text("单集：", "Episode:")}</li>
        <li className="home-source-url">https://xiaoyuzhoufm.com/episode/&#123;episode-id&#125;</li>

        <li className="home-source-heading">
          <span className="home-source-rss-mark" aria-hidden="true"><AppIcon name="rss" size={16} /></span>
          <span>RSS</span>
        </li>
        <li className="home-source-note">• {text("任何有效的播客 RSS Feed 地址", "Any valid podcast RSS feed URL")}</li>
        <li className="home-source-note">• {text("RSS Feed 可以作为本地私有内容导入", "RSS feeds can be imported as private content")}</li>
      </ul>
      <button ref={closeRef} type="button" className="home-source-dialog-close" onClick={close} aria-label={text("关闭", "Close")}>
        <AppIcon name="x" size={16} />
      </button>
    </section>
  </div>;
}
