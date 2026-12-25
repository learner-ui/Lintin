"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toBlob } from "html-to-image";

function downloadImage(blob: Blob) {
  const url = URL.createObjectURL(blob), anchor = document.createElement("a");
  anchor.href = url; anchor.download = "lintin-clip.png"; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return Promise.resolve();
}

/** `save` delivers the rendered PNG: a browser download on Web, the system Share Sheet on iOS. */
export function useClipShareImage(card: RefObject<HTMLDivElement | null>, save: (png: Blob) => Promise<void> = downloadImage) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function exportImage(copy: boolean) {
    if (pending.current || !card.current) return;
    pending.current = true; setBusy(true); setError("");
    try {
      const node = card.current;
      const png = async () => {
        await document.fonts.ready;
        await Promise.all([...node.querySelectorAll("img")].map(image => image.decode()));
        const blob = await toBlob(node, { pixelRatio: 2, skipFonts: true, backgroundColor: "#fffdf8" });
        if (!blob) throw new Error("无法生成图片，请重试 / Could not generate image");
        return blob;
      };
      if (copy) {
        if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("此浏览器不支持复制图片，请下载 / Download the image in this browser");
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
      } else {
        const blob = await png();
        if (!alive.current) return;
        await save(blob);
      }
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  return { busy, error, exportImage };
}
