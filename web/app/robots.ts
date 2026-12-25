import type { MetadataRoute } from "next";

/** Personal surfaces and the API stay out of crawlers; public preview pages are
 * discoverable through the public-only sitemap (ADR 0001 游客预览 §SEO). */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/api/",
          "/login",
          "/dashboard/settings",
          "/dashboard/billing",
          "/dashboard/downloads",
          "/dashboard/jobs",
          "/dashboard/lists",
          "/dashboard/clips",
          "/dashboard/episodes/upload",
          "/dashboard/new",
          "/dashboard/ask",
          "/dashboard/podcasts$",
        ],
      },
    ],
  };
}
