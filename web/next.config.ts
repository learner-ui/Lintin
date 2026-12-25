import type { NextConfig } from "next";
import path from "node:path";

const apiOrigin = normalizeApiOrigin(
  process.env.PNLAB_API_ORIGIN ?? "http://127.0.0.1:8877",
);

const nextConfig: NextConfig = {
  // Shared domain lives beside web. Turbopack excludes files outside its root.
  // https://nextjs.org/docs/app/api-reference/config/next-config-js/turbopack#root-directory
  turbopack: { root: path.resolve(__dirname, "..") },
  // Stable review snapshots must never share artifacts with dev or render tests.
  distDir: process.env.PNLAB_PREVIEW === "1" ? ".next-preview" : ".next",
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  // The development badge occupies a real pointer target in the viewport and
  // obscures compact bottom-sheet controls. Runtime/build errors still use
  // Next's error overlay; only the movable status badge is disabled.
  devIndicators: false,
  // No framework banner on a public server.
  poweredByHeader: false,
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;

function normalizeApiOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("PNLAB_API_ORIGIN must use http or https");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("PNLAB_API_ORIGIN must be an origin without credentials or query data");
  }
  return url.origin;
}
