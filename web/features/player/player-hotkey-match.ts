export const TRANSCRIPT_SYNC_HOTKEY_EVENT = "pnlab:toggle-transcript-sync";

type KeyInput = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing" | "defaultPrevented">;

export function matchPlayerHotkey(event: KeyInput) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    if (key === "c") return "clip";
    if (key === "<") return "slower";
    if (key === ">") return "faster";
    if (key === "?") return "help";
    return null;
  }
  if (key === "k") return "play";
  if (key === "j") return "back";
  if (key === "l") return "forward";
  if (key === "s") return "sync";
  return null;
}

export function isHotkeyEditingTarget(target: Element | null) {
  return Boolean(target?.closest('textarea, select, input:not([type="range"]):not([type="button"]):not([type="submit"]), [contenteditable]:not([contenteditable="false"]), [role="textbox"]'));
}
