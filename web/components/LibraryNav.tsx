"use client";

import { ShellLink as Link, useShellPlatform } from "./ShellPlatform";
import { forwardRef } from "react";
import { AppIcon, type AppIconName } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";

export const LibraryNav = forwardRef<HTMLElement, { onCreateList?: () => void }>(function LibraryNav({ onCreateList }, ref) {
  const { pathname } = useShellPlatform();
  const { text } = useLanguage();
  const items: Array<{ href: string; label: string; icon: AppIconName }> = [
    { href: "/dashboard/episodes", label: text("节目", "Episodes"), icon: "disc-3" },
    { href: "/dashboard/podcasts", label: text("播客", "Podcasts"), icon: "podcast" },
    { href: "/dashboard/clips", label: text("片段", "Clips"), icon: "scissors" },
    { href: "/dashboard/lists", label: text("列表", "Lists"), icon: "list" },
  ];
  const episodeIndex = pathname === "/dashboard/episodes";
  const podcastIndex = pathname === "/dashboard/podcasts";
  const listsIndex = pathname === "/dashboard/lists";
  return (
    <header ref={ref} className="library-section-header">
      <nav className="library-tabs" aria-label={text("资料库分类", "Library sections")}>
        {items.map(({ href, label, icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return <Link key={href} href={href} className={active ? "active" : ""}><AppIcon name={icon} /><span>{label}</span></Link>;
        })}
      </nav>
      <div className="library-section-actions">
        {episodeIndex ? <Link href="/dashboard/episodes/upload"><AppIcon name="upload" size={16} />{text("上传", "Upload")}</Link> : null}
        {episodeIndex || podcastIndex ? <Link href="/dashboard/new"><AppIcon name="circle-plus" size={16} />{text("发现更多", "Find more")}</Link> : null}
        {listsIndex && onCreateList ? <button type="button" className="library-create-action" onClick={onCreateList}><AppIcon name="plus" size={15} />{text("新建", "Create")}</button> : null}
      </div>
    </header>
  );
});
