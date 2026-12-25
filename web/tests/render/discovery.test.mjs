import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { createNextServer } from "../support/next-server.mjs";
import { readStylesheets } from "../support/source-contract.mjs";

const nextServer = createNextServer({ projectRoot: new URL("../../", import.meta.url), port: 3417 });

before(nextServer.start);
after(nextServer.stop);

const render = (pathname) => nextServer.render(pathname);

test("ships Podwise-aligned local discovery pages at their dedicated routes", async () => {
  const [discovery, episodesRoute, podcastsRoute, latestRoute, trendingLayout, home, sourceMark, shell, rootLayout, css, frameworkCss, labPackage, matrix, fixture] = await Promise.all([
    Promise.all(["discovery-page.tsx", "discovery-page-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/trending/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/trending/episodes/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/trending/podcasts/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/trending/latest/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/trending/layout.tsx", import.meta.url), "utf8"),
    Promise.all(["page.tsx", "home-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/home/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/ContentSourceMark.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/discovery-pages.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/discovery-card-continuity-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/discovery-card-fixture.mjs", import.meta.url), "utf8"),
  ]);

  for (const pathname of [
    "/dashboard/trending/episodes",
    "/dashboard/trending/podcasts",
    "/dashboard/trending/latest",
  ]) {
    const response = await render(pathname);
    assert.equal(response.status, 200);
  }

  assert.match(episodesRoute, /kind="episodes"/);
  assert.match(podcastsRoute, /kind="podcasts"/);
  assert.match(latestRoute, /kind="latest"/);
  assert.match(discovery, /Trending Episodes/);
  assert.match(discovery, /Trending Podcasts/);
  assert.match(discovery, /Latest Processed/);
  assert.match(discovery, /\/api\/discovery\/episodes\?kind=/);
  assert.match(discovery, /\/api\/discovery\/podcasts\?limit=100/);
  assert.match(discovery, /categoryQuery/);
  assert.doesNotMatch(discovery, /rankEpisodes|rankPodcasts|episodeScore/);
  assert.match(discovery, /discovery-episode-card/);
  assert.match(discovery, /discovery-podcast-card/);
  assert.match(discovery, /discovery-episode-card ui-reveal-card is-episode/);
  assert.match(discovery, /discovery-card-chevron ui-reveal-card-chevron/);
  assert.match(discovery, /DISCOVERY_RETURN_POSITION_KEY_PREFIX = "shengzhi-discovery-return-position-v1"/);
  assert.doesNotMatch(discovery, /if \(kind === "latest"\) return/);
  assert.match(discovery, /const returnItemCount = kind === "podcasts" \? podcasts\.length : episodes\.length/);
  assert.match(discovery, /const detailPrefix = kind === "podcasts" \? "\/dashboard\/podcasts\/" : "\/dashboard\/episodes\/"/);
  assert.match(discovery, /restoreDiscoveryPosition\(returnPositionKey, !loading && returnItemCount > 0\)/);
  assert.match(discovery, /addEventListener\("pointerdown", saveReturnPosition, true\)/);
  assert.match(discovery, /target\?\.closest\?\.\("\.discovery-grid a\[href\]"\)/);
  assert.match(discovery, /source = routeLocation\(window\.location\)/);
  assert.match(discovery, /source: `\$\{source\.pathname\}\$\{source\.search\}`/);
  // Query matching, one-shot restoration and input priority are behavior-tested.
  const restore = await readFile(new URL("../../features/discovery/discovery-scroll-restoration.ts", import.meta.url), "utf8");
  assert.match(restore, /saved\.source !==/);
  assert.match(restore, /browser\.scrollTo\(\{ top, behavior: "instant" \}\)/);
  assert.match(restore, /sessionStorage\.removeItem\(key\)/);
  assert.doesNotMatch(discovery, /className="discovery-podcast-card[^"\n]*ui-reveal-card/);
  assert.match(discovery, /kind === "episodes" \? "library" : kind === "podcasts" \? "podcast" : "newspaper"/);
  assert.doesNotMatch(discovery, /library-toolbar|filter-tabs|small-search/);
  assert.match(home, /href="\/dashboard\/trending\/episodes"/);
  assert.match(home, /href="\/dashboard\/trending\/podcasts"/);
  assert.match(home, /href="\/dashboard\/trending\/latest"/);
  assert.match(home, /<ContentSourceMark provider=\{episode\.source_provider\}/);
  assert.match(discovery, /<ContentSourceMark provider=\{episode\.source_provider\}/);
  assert.match(sourceMark, /content-source-mark is-youtube/);
  assert.match(sourceMark, /aria-label="YouTube"/);
  assert.match(shell, /pathname\.startsWith\("\/dashboard\/trending\/"\)/);
  assert.match(shell, /window\.scrollTo\(\{ top: 0, behavior: "smooth" \}\)/);
  assert.match(trendingLayout, /\.\.\/\.\.\/discovery-pages\.css/);
  assert.doesNotMatch(rootLayout, /discovery-pages\.css/);
  assert.match(css, /\.discovery-grid\s*\{[^}]*repeat\(3, minmax\(0, 1fr\)\);[^}]*gap:\s*16px/s);
  assert.match(css, /body:has\(\.discovery-page\) \.page-frame\s*\{[^}]*padding:\s*16px 0 110px/s);
  assert.match(css, /\.discovery-episode-card\s*\{[^}]*height:\s*88px;[^}]*padding:\s*4px/s);
  assert.match(css, /\.discovery-episode-card\.ui-reveal-card\.is-episode \.discovery-card-chevron\.ui-reveal-card-chevron\s*\{[^}]*top:\s*calc\(100% - 16px\)/s);
  assert.match(css, /\.discovery-episode-cover\s*\{[^}]*width:\s*80px;[^}]*height:\s*80px/s);
  assert.match(css, /\.discovery-podcast-card\s*\{[^}]*height:\s*96px/s);
  assert.match(css, /\.discovery-podcast-card > img,[\s\S]*width:\s*96px;[^}]*height:\s*96px/s);
  assert.match(css, /@media \(max-width:\s*1279px\)[\s\S]*repeat\(2, minmax\(0, 1fr\)\)/s);
  assert.match(css, /@media \(max-width:\s*900px\)[\s\S]*\.discovery-grid\s*\{[^}]*grid-template-columns:\s*1fr/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*body:has\(\.discovery-page\) \.topbar\s*\{[^}]*height:\s*32px;[^}]*min-height:\s*32px/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*body:has\(\.discovery-page\) \.topbar-actions\s*\{[^}]*width:\s*auto/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(frameworkCss, /\.ui-reveal-card:active,[\s\S]*\.ui-reveal-card:focus-visible\s*\{[^}]*80%/s);
  assert.match(frameworkCss, /\.ui-reveal-card-chevron\s*\{[^}]*right:\s*8px;[^}]*opacity:\s*0;[^}]*var\(--ui-motion-fast\)/s);
  assert.match(labPackage, /"discovery-card-continuity-matrix": "node scripts\/discovery-card-continuity-matrix\.mjs"/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/s);
  assert.match(matrix, /\/dashboard\/trending\/episodes[\s\S]*\/dashboard\/trending\/podcasts[\s\S]*\/dashboard\/trending\/latest/s);
  assert.match(matrix, /touch-390[\s\S]*reduced-motion/);
  assert.match(matrix, /page\.goBack/);
  assert.match(matrix, /runReturnRestoration/);
  assert.match(matrix, /return\/\$\{viewport\.name\}\/\$\{route\.name\}/);
  assert.match(matrix, /returnRoutes = routes/);
  assert.match(matrix, /shengzhi-discovery-return-position-v1:\$\{route\.name\}/);
  assert.match(matrix, /for \(const route of returnRoutes\)/);
  assert.match(matrix, /return snapshot is missing/);
  assert.match(matrix, /saved\.destination !== href/);
  assert.match(matrix, /snapshotPresent/);
  assert.match(matrix, /direct revisit replayed stale state/);
  assert.match(matrix, /request\.method\(\) !== "GET"/);
  assert.match(matrix, /Local five-width safety and interaction regression/);
  assert.match(matrix, /installDiscoveryCardFixtureRoutes/);
  assert.match(fixture, /\/api\/discovery\/episodes/);
  assert.match(fixture, /\/api\/discovery\/podcasts/);
  assert.match(fixture, /i\.ytimg\.com/);
  assert.match(fixture, /hqdefault\.jpg/);
  assert.match(fixture, /Array\.from\(\{ length: 39 \}/);
  assert.match(fixture, /detailResourceMatch/);
  assert.match(fixture, /podcastDetailMatch/);
  assert.match(fixture, /publicPodcastEpisodesMatch/);
  assert.match(fixture, /public_episodes: podcast\.episode_count/);
  assert.match(fixture, /audit\.forbiddenRequests\.push/);
  assert.match(fixture, /record\.method !== "GET"/);
  assert.match(fixture, /related\|translations\|processing/);
  assert.match(fixture, /\/api\/asr\/providers/);
  assert.match(fixture, /\/api\/ai\/providers/);
  assert.doesNotMatch(matrix, /fetchJson\(\/api\/discovery/);
});

test("ships episode-based editorial collection index and detail routes", async () => {
  const [overview, detail, collectionsLayout, home, shell, rootLayout, css, discoveryTypes, labPackage, matrix, fixture] = await Promise.all([
    Promise.all(["page.tsx", "collections-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/collections/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["collection-detail.tsx", "collection-detail-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/collections/[id]/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/collections/layout.tsx", import.meta.url), "utf8"),
    Promise.all(["page.tsx", "home-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/home/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readStylesheets("collections-personal.css", "collections-editorial.css", "collections-detail.css"),
    readFile(new URL("../../lib/discovery.ts", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/public-collections-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/public-collections-fixture.mjs", import.meta.url), "utf8"),
  ]);

  for (const pathname of ["/dashboard/collections", "/dashboard/collections/editor-picks"]) {
    const response = await render(pathname);
    assert.equal(response.status, 200);
  }

  assert.match(overview, /\/api\/discovery\/collections/);
  assert.match(overview, /editorial-collection-grid/);
  assert.match(overview, /Link className="editorial-collection-card"/);
  assert.match(overview, /collection\.episodes\.slice\(0, 3\)/);
  assert.match(overview, /editorial-collection-count/);
  assert.match(detail, /\/api\/discovery\/collections\/\$\{encodeURIComponent\(collectionId\)\}/);
  assert.match(detail, /editorial-collection-hero/);
  assert.match(detail, /<ContentSourceMark provider=\{episode\.source_provider\}/);
  assert.match(detail, /provider\.includes\("youtube"\)\) return "YouTube"/);
  assert.match(detail, /collection\.episodes\.map/);
  assert.match(detail, /processing_status === "SEARCHABLE"/);
  assert.match(detail, /sourceLabel\(episode\.source_provider\)/);
  assert.match(detail, /episode\.episode_image_url \|\| episode\.podcast_image_url/);
  assert.match(detail, /plainDescription\(episode\.description\)/);
  assert.match(detail, /queue_action: "end"/);
  assert.match(detail, /player\.playEpisode/);
  assert.match(detail, /useDashboardScrollChrome/);
  assert.match(detail, /label: `Collection: \$\{collection\.name\}`/);
  assert.match(detail, /<h1 ref=\{titleRef\}>/);
  assert.match(home, /\/dashboard\/collections\/\$\{encodeURIComponent\(collection\.id\)\}/);
  assert.match(shell, /pathname\.startsWith\("\/dashboard\/collections"\)/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.match(shell, /icon="arrow-up-to-line"/);
  assert.match(collectionsLayout, /\.\.\/\.\.\/collections-editorial\.css/);
  assert.doesNotMatch(rootLayout, /collections-(?:personal|editorial|detail)\.css/);
  assert.doesNotMatch(rootLayout, /collections\.css/);
  assert.match(discoveryTypes, /episode_count: number;[\s\S]*episodes: DiscoveryEpisode\[\]/);
  assert.doesNotMatch(discoveryTypes, /podcast_count: number;[\s\S]*podcasts: DiscoveryPodcast\[\]/);
  assert.match(css, /\.editorial-collection-grid\s*\{[^}]*repeat\(4, minmax\(0, 1fr\)\);[^}]*gap:\s*24px/s);
  assert.match(css, /\.editorial-collection-card\s*\{[^}]*box-sizing:\s*content-box;[^}]*padding:\s*4px;[^}]*150ms/s);
  const coverCss = await readFile(new URL("../../features/discovery/collection-cover.module.css", import.meta.url), "utf8");
  assert.match(coverCss, /\.cover\s*\{[^}]*height:\s*112px;[^}]*flex:\s*0 0 112px/s);
  assert.match(css, /\.editorial-collection-count\s*\{[^}]*translateX\(16px\);[^}]*150ms/s);
  assert.match(css, /\.editorial-collection-hero\s*\{[^}]*min-height:\s*281px;[^}]*144px;[^}]*padding:\s*96px 24px 40px/s);
  assert.match(css, /\.editorial-collection-episode\s*\{[^}]*min-height:\s*150px;[^}]*grid-template-columns:\s*64px minmax\(0, 1fr\);[^}]*padding:\s*12px/s);
  assert.match(coverCss, /@media \(min-width:\s*1024px\)[\s\S]*\.cover\s*\{[^}]*height:\s*128px;[^}]*flex-basis:\s*128px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.editorial-collection-episode\s*\{[^}]*grid-template-columns:\s*48px minmax\(0, 1fr\)/s);
  assert.match(labPackage, /"public-collections-matrix": "node scripts\/public-collections-matrix\.mjs"/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/);
  assert.match(matrix, /\/dashboard\/collections\/\$\{fixture\.primary\.id\}/);
  assert.match(matrix, /page\.goBack/);
  assert.match(matrix, /runReducedMotion/);
  assert.match(fixture, /\/api\/discovery\/collections/);
  assert.match(fixture, /record\.method !== "GET"/);
  assert.match(fixture, /audit\.forbiddenRequests\.push/);
  assert.match(fixture, /i\.ytimg\.com/);
  assert.match(fixture, /\/api\/episodes/);
});
