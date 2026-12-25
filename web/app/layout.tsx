import type { Metadata } from "next";
import { headers } from "next/headers";
import { LanguageProvider } from "../components/LanguageProvider";
import touchInputs from "../features/accounts/touch-inputs.module.css";
import "@fontsource-variable/inter";
import "@fontsource/roboto-mono/400.css";
import "@fontsource/roboto-mono/500.css";
import "./globals.css";
import "./podwise-alignment.css";
import "./player-alignment.css";
import "./player-settings.css";
import "./player-queue.css";
import "./player-hotkeys.css";
import "./clip-workflow.css";
import "./ask-workbench.css";
import "./add-content.css";
import "./episode-add-to-list.css";
import "./responsive-system.css";
import "./touch-interactions.css";
import "./player-touch.css";
import "./library-alignment.css";
import "./library-controls.css";
import "./library-dialogs.css";
import "./library-touch.css";
import "./library-rows.css";
import "./sidebar-alignment.css";
import "./ui-framework.css";

const title = "聆听 · 本地播客知识库";
const description = "搜索、收听并生成忠实逐字稿的本地播客知识工作台。";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const rawHost = requestHeaders.get("x-forwarded-host") || requestHeaders.get("host");
  const host = (rawHost || "localhost:3000").replace(/[^A-Za-z0-9.:[\]-]/g, "");
  const forwardedProtocol = requestHeaders.get("x-forwarded-proto");
  const protocol = forwardedProtocol === "http" || forwardedProtocol === "https"
    ? forwardedProtocol
    : host.startsWith("localhost") || host.startsWith("127.0.0.1")
      ? "http"
      : "https";
  const origin = `${protocol}://${host}`;
  const imageUrl = `${origin}/og.png`;
  return {
    // Absolute-URL base for sitemap/canonical/OG on whichever host serves the app.
    metadataBase: new URL(origin),
    // Every page self-canonicalizes; the sitemap decides which URLs exist at all.
    alternates: { canonical: "./" },
    title,
    description,
    applicationName: "聆听",
    manifest: "/manifest.webmanifest",
    appleWebApp: { capable: true, title: "聆听", statusBarStyle: "default" },
    icons: {
      icon: "/favicon.svg",
      shortcut: "/favicon.svg",
      apple: "/icons/apple-touch-icon.png",
    },
    openGraph: {
      title,
      description,
      type: "website",
      images: [{ url: imageUrl, width: 1536, height: 1024, alt: "聆听 · 忠实逐字稿知识库" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imageUrl],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" data-scroll-behavior="smooth">
      <body className={touchInputs.safeInputs}><LanguageProvider>{children}</LanguageProvider></body>
    </html>
  );
}
