import type { AppIconName } from "../../../../components/AppIcon";
import type { WorkspaceTab } from "./episode-types";

export function episodeWorkspaceTabs(text: (zh: string, en: string) => string): Array<[WorkspaceTab, string, AppIconName]> {
  return [
    ["summary", text("摘要", "Summary"), "summary"],
    ["mindmap", text("思维导图", "Mind map"), "brain"],
    ["transcript", text("逐字稿", "Transcript"), "captions"],
    ["clips", text("片段", "Clips"), "scissors"],
    ["keywords", text("关键词", "Keywords"), "lightbulb"],
    ["highlights", text("高亮", "Highlights"), "quote"],
    ["shownotes", text("节目说明", "Show notes"), "notebook"],
  ];
}
