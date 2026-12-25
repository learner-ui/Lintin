import type { MetadataRoute } from "next";

/** Stable install identity; independent of the episode/login URL used to install.
 * https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/#manifest-id */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/lintin-web-app",
    name: "聆听",
    short_name: "聆听",
    description: "收听播客，阅读逐字稿和知识笔记。",
    start_url: "/dashboard/home",
    scope: "/",
    display: "standalone",
    lang: "zh-CN",
    background_color: "#fffdf8",
    theme_color: "#7257e8",
    icons: [
      { src: "/icons/lintin-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/lintin-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
