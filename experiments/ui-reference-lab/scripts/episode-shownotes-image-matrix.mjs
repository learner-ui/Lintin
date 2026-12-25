#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const apiOrigin = process.env.SHOWNOTES_API_ORIGIN || "http://127.0.0.1:8877";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(
  labRoot,
  "artifacts",
  `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-shownotes-image-matrix`,
);
const targets = [
  {
    episodeId: 4255,
    expectedAnchorTexts: [],
    expectedHrefCount: 12,
    expectedImageCount: 2,
    expectedCaption: "20 世纪 80 年代初中国民航头等舱服务",
  },
  {
    episodeId: 3965,
    expectedAnchorTexts: [],
    expectedHrefCount: 3,
    expectedImageCount: 26,
    expectedCaption: null,
  },
  {
    episodeId: 4258,
    expectedAnchorTexts: [
      "声东击西",
      "What's Next｜科技早知道",
      "商业WHY酱",
      "跳进兔子洞",
      "跳进兔子洞第三季",
      "吃喝玩乐了不起",
      "不止金钱",
      "泡腾 VC",
      "反潮流俱乐部",
    ],
    expectedHrefCount: 17,
    expectedImageCount: 3,
    expectedCaption: "图：各大鞋履品牌的「芭蕾风」产品",
  },
  {
    episodeId: 315,
    expectedAnchorTexts: [],
    expectedHrefCount: 12,
    expectedImageCount: 1,
    expectedCaption: null,
  },
  {
    episodeId: 3970,
    expectedAnchorTexts: [],
    expectedHrefCount: 3,
    expectedImageCount: 50,
    expectedCaption: null,
  },
];
const viewports = [
  { name: "phone-320", width: 320, height: 700, mobile: true },
  { name: "phone-390", width: 390, height: 844, mobile: true },
  { name: "tablet-768", width: 768, height: 1024, mobile: true },
  { name: "desktop-1024", width: 1024, height: 768, mobile: false },
  { name: "desktop-1440", width: 1440, height: 900, mobile: false },
];

function jsonResponse(route, value) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(value),
  });
}

function recordFailure(failures, condition, message) {
  if (!condition) failures.push(message);
}

async function waitForImage(image) {
  await image.scrollIntoViewIfNeeded();
  await image.evaluate((element) => {
    if (element.complete) return;
    return new Promise((resolveImage) => {
      const finish = () => resolveImage();
      element.addEventListener("load", finish, { once: true });
      element.addEventListener("error", finish, { once: true });
      window.setTimeout(finish, 10_000);
    });
  });
}

async function inspectShownotes(page, expectedCaption) {
  return page.evaluate((captionNeedle) => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        top: Number(value.top.toFixed(2)),
        right: Number(value.right.toFixed(2)),
        bottom: Number(value.bottom.toFixed(2)),
        left: Number(value.left.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      };
    };
    const shownotes = document.querySelector(
      ".workspace-content-shownotes .shownotes, .episode-unprocessed .shownotes",
    );
    const prose = shownotes?.querySelector(".shownotes-prose") || null;
    const relatedHeading = document.querySelector(".related-heading");
    const images = Array.from(prose?.querySelectorAll("img") || []);
    const anchors = Array.from(prose?.querySelectorAll("a[href]") || []);
    const caption = captionNeedle
      ? Array.from(prose?.querySelectorAll("p") || []).find((paragraph) =>
        paragraph.textContent?.includes(captionNeedle))
      : null;
    const captionTextNode = caption
      ? Array.from(caption.childNodes).find((node) => node.nodeType === Node.TEXT_NODE
        && node.textContent?.includes(captionNeedle))
      : null;
    const captionTextRange = captionTextNode ? document.createRange() : null;
    captionTextRange?.selectNodeContents(captionTextNode);
    const shownotesRect = rect(shownotes);
    const relatedHeadingRect = rect(relatedHeading);
    const visualViewport = window.visualViewport ? {
      height: window.visualViewport.height,
      offsetLeft: window.visualViewport.offsetLeft,
      width: window.visualViewport.width,
    } : null;
    return {
      anchors: anchors.map((anchor) => {
        const style = getComputedStyle(anchor);
        return {
          color: style.color,
          fontWeight: style.fontWeight,
          href: anchor.getAttribute("href"),
          parentColor: getComputedStyle(anchor.parentElement || prose).color,
          pointerEvents: style.pointerEvents,
          rel: anchor.getAttribute("rel") || "",
          tagName: anchor.tagName,
          target: anchor.getAttribute("target"),
          text: anchor.textContent?.trim() || "",
          textDecorationColor: style.textDecorationColor,
          textDecorationLine: style.textDecorationLine,
        };
      }),
      caption: rect(caption),
      captionAfterFirstImage: Boolean(
        caption
        && images[0]
        && (images[0].compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING),
      ),
      captionText: rect(captionTextRange),
      emptyParagraphCount: Array.from(prose?.querySelectorAll("p") || [])
        .filter((paragraph) => !paragraph.textContent?.trim() && paragraph.querySelector("img") === null)
        .length,
      gapToRelated: shownotesRect && relatedHeadingRect
        ? Number((relatedHeadingRect.top - shownotesRect.bottom).toFixed(2))
        : null,
      horizontalOverflow: Number(
        (document.documentElement.scrollWidth - document.documentElement.clientWidth).toFixed(2),
      ),
      imageCount: images.length,
      images: images.map((image) => ({
        className: image.className,
        complete: image.complete,
        currentSrc: image.currentSrc,
        hidden: image.hidden,
        naturalHeight: image.naturalHeight,
        naturalWidth: image.naturalWidth,
        rect: rect(image),
        src: image.getAttribute("src"),
      })),
      prose: rect(prose),
      relatedHeading: relatedHeadingRect,
      rootBreakCount: Array.from(prose?.children || [])
        .filter((element) => element.tagName === "BR").length,
      selectedTab: document.querySelector(".workspace-tabs [aria-selected='true']")?.textContent?.trim() || null,
      shownotes: shownotesRect,
      unprocessed: Boolean(document.querySelector(".episode-unprocessed")),
      visualHorizontalOverflow: visualViewport
        ? Number(Math.max(
          0,
          document.documentElement.scrollWidth
            - visualViewport.width
            - visualViewport.offsetLeft,
        ).toFixed(2))
        : null,
      visualViewport,
    };
  }, expectedCaption);
}

async function inspectHoveredAnchor(page) {
  return page.locator(".shownotes .shownotes-prose a[href]").first().evaluate(
    (anchor) => {
      const style = getComputedStyle(anchor);
      return {
        color: style.color,
        parentColor: getComputedStyle(anchor.parentElement || anchor).color,
        textDecorationColor: style.textDecorationColor,
        textDecorationLine: style.textDecorationLine,
      };
    },
  );
}

const fixtures = [];
for (const target of targets) {
  const detailUrl = new URL(`/api/episodes/${target.episodeId}?include_related=false`, apiOrigin);
  const detailResponse = await fetch(detailUrl);
  if (!detailResponse.ok) {
    throw new Error(`Episode preflight returned HTTP ${detailResponse.status}: ${detailUrl}`);
  }
  const detail = await detailResponse.json();
  const descriptionHtml = String(detail.episode?.description_html || "");
  const projectedImageCount = (descriptionHtml.match(/<img\b/gi) || []).length;
  const projectedHrefCount = (descriptionHtml.match(/<a\b[^>]*\shref=/gi) || []).length;
  if (
    projectedImageCount !== target.expectedImageCount
    || projectedHrefCount !== target.expectedHrefCount
    || descriptionHtml.includes('src="http://')
  ) {
    throw new Error(
      `Episode ${target.episodeId} Shownotes preflight mismatch: `
      + `images=${projectedImageCount}, hrefs=${projectedHrefCount}.`,
    );
  }
  fixtures.push({
    ...target,
    descriptionHtml,
    detail,
    projectedHrefCount,
    projectedImageCount,
    workspaceReady: Boolean(detail.quality?.workspace_ready),
  });
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];

try {
  for (const fixture of fixtures) {
    for (const viewport of viewports) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        hasTouch: viewport.mobile,
        isMobile: viewport.mobile,
        deviceScaleFactor: viewport.mobile ? 2 : 1,
      });
      const page = await context.newPage();
      const audit = {
        consoleErrors: [],
        imageResponses: [],
        mutations: [],
        pageErrors: [],
        requestFailures: [],
      };
      page.on("console", (message) => {
        if (message.type() === "error") audit.consoleErrors.push(message.text());
      });
      page.on("pageerror", (error) => audit.pageErrors.push(String(error)));
      page.on("requestfailed", (request) => {
        if (request.resourceType() === "image") {
          audit.requestFailures.push({
            error: request.failure()?.errorText || "failed",
            url: request.url(),
          });
        }
      });
      page.on("response", (response) => {
        if (response.request().resourceType() === "image") {
          audit.imageResponses.push({ status: response.status(), url: response.url() });
        }
      });
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!["GET", "HEAD"].includes(request.method())) {
          audit.mutations.push(`${request.method()} ${url.pathname}`);
          await route.abort("blockedbyclient");
          return;
        }
        if (url.pathname === `/api/episodes/${fixture.episodeId}`) {
          await jsonResponse(route, fixture.detail);
          return;
        }
        if (url.pathname === "/api/episodes" && url.searchParams.get("state") === "history") {
          await jsonResponse(route, []);
          return;
        }
        await route.fallback();
      });

      const failures = [];
      try {
        await page.goto(
          `${baseUrl}/dashboard/episodes/${fixture.episodeId}?tab=shownotes`,
          { waitUntil: "domcontentloaded", timeout: 45_000 },
        );
        const prose = page.locator(".shownotes .shownotes-prose");
        await prose.waitFor({ timeout: 30_000 });
        await page.locator(".related-heading").waitFor({ timeout: 30_000 });
        await page.waitForFunction(
          (expected) => document.querySelectorAll(
            ".shownotes .shownotes-prose img",
          ).length === expected,
          fixture.expectedImageCount,
          { timeout: 20_000 },
        );
        const images = prose.locator("img");
        for (let index = 0; index < await images.count(); index += 1) {
          await waitForImage(images.nth(index));
        }
        await page.waitForTimeout(150);
        const state = await inspectShownotes(page, fixture.expectedCaption);
        const imageUrls = new Set(state.images.flatMap((image) => [image.src, image.currentSrc]));
        const relevantFailures = audit.requestFailures.filter((item) => imageUrls.has(item.url));
        const responseByUrl = new Map(audit.imageResponses.map((item) => [item.url, item.status]));

        recordFailure(failures, state.imageCount === fixture.expectedImageCount, `${viewport.name}: expected ${fixture.expectedImageCount} images, received ${state.imageCount}`);
        recordFailure(failures, state.anchors.length === fixture.expectedHrefCount, `${viewport.name}: expected ${fixture.expectedHrefCount} hrefs, received ${state.anchors.length}`);
        recordFailure(failures, state.rootBreakCount === 0, `${viewport.name}: found ${state.rootBreakCount} root-level break nodes`);
        recordFailure(failures, state.emptyParagraphCount === 0, `${viewport.name}: found ${state.emptyParagraphCount} empty paragraphs`);
        if (fixture.workspaceReady) {
          recordFailure(failures, state.selectedTab?.includes("节目说明") || state.selectedTab === "Show notes", `${viewport.name}: Shownotes tab is not active`);
        } else {
          recordFailure(failures, state.unprocessed, `${viewport.name}: the unprocessed episode host is missing`);
        }
        recordFailure(failures, Math.abs(state.horizontalOverflow) <= 0.5, `${viewport.name}: layout overflow is ${state.horizontalOverflow}px`);
        recordFailure(failures, !viewport.mobile || Math.abs(state.visualHorizontalOverflow || 0) <= 0.5, `${viewport.name}: visual viewport overflow is ${state.visualHorizontalOverflow}px`);
        recordFailure(failures, state.gapToRelated !== null && Math.abs(state.gapToRelated - 64) <= 0.75, `${viewport.name}: Shownotes-to-Related gap is ${state.gapToRelated}px`);
        recordFailure(failures, state.anchors.every((anchor) => anchor.color === anchor.parentColor), `${viewport.name}: an anchor does not inherit its surrounding text color: ${JSON.stringify(state.anchors)}`);
        recordFailure(failures, state.anchors.every((anchor) => Number(anchor.fontWeight) >= 700), `${viewport.name}: an anchor is not bold: ${JSON.stringify(state.anchors)}`);
        recordFailure(failures, state.anchors.every((anchor) => anchor.textDecorationLine.includes("underline") && anchor.textDecorationColor === anchor.color), `${viewport.name}: an anchor underline is missing or uses another color`);
        recordFailure(failures, state.anchors.every((anchor) => anchor.tagName === "A" && anchor.pointerEvents !== "none"), `${viewport.name}: an anchor is not pointer-operable: ${JSON.stringify(state.anchors)}`);
        recordFailure(failures, state.anchors.every((anchor) => anchor.target === "_blank"), `${viewport.name}: an anchor does not open in a new tab: ${JSON.stringify(state.anchors)}`);
        recordFailure(failures, state.anchors.every((anchor) => {
          const relTokens = anchor.rel.split(/\s+/).filter(Boolean);
          return relTokens.includes("noreferrer") && relTokens.includes("noopener");
        }), `${viewport.name}: an anchor is missing noreferrer/noopener: ${JSON.stringify(state.anchors)}`);
        for (const expectedText of fixture.expectedAnchorTexts) {
          const exactAnchors = state.anchors.filter((anchor) => anchor.text === expectedText);
          recordFailure(failures, exactAnchors.length === 1, `${viewport.name}: expected one independent ${JSON.stringify(expectedText)} anchor, received ${exactAnchors.length}`);
          const expectedLink = prose.getByRole("link", { name: expectedText, exact: true });
          if (await expectedLink.count() === 1) {
            await expectedLink.click({ trial: true });
          }
        }
        recordFailure(failures, state.images.every((image) => image.src?.startsWith("https://")), `${viewport.name}: an image did not use HTTPS`);
        recordFailure(failures, state.images.every((image) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0), `${viewport.name}: an image did not decode: ${JSON.stringify(state.images)}`);
        recordFailure(failures, state.images.every((image) => !image.hidden && !image.className.includes("shownotes-image-unavailable")), `${viewport.name}: an image entered the unavailable fallback`);
        recordFailure(failures, state.images.every((image) => image.rect && state.prose && image.rect.left >= state.prose.left - 1 && image.rect.right <= state.prose.right + 1), `${viewport.name}: an image escaped the Shownotes column`);
        if (fixture.expectedCaption) {
          recordFailure(failures, Boolean(state.images[0]?.rect && state.captionText && state.captionAfterFirstImage && state.images[0].rect.bottom <= state.captionText.top + 1), `${viewport.name}: source image is not before its caption text`);
        }
        recordFailure(failures, state.images.every((image) => responseByUrl.has(image.currentSrc) && (responseByUrl.get(image.currentSrc) || 0) >= 200 && (responseByUrl.get(image.currentSrc) || 0) < 300), `${viewport.name}: image response was not 2xx: ${JSON.stringify(audit.imageResponses)}`);
        recordFailure(failures, relevantFailures.length === 0, `${viewport.name}: Shownotes image requests failed: ${JSON.stringify(relevantFailures)}`);
        recordFailure(failures, audit.consoleErrors.length === 0, `${viewport.name}: console errors: ${JSON.stringify(audit.consoleErrors)}`);
        recordFailure(failures, audit.pageErrors.length === 0, `${viewport.name}: page errors: ${JSON.stringify(audit.pageErrors)}`);
        recordFailure(failures, audit.mutations.length === 0, `${viewport.name}: business mutations: ${JSON.stringify(audit.mutations)}`);

        let hoveredAnchor = null;
        if (!viewport.mobile && fixture.expectedHrefCount > 0) {
          const firstAnchor = prose.locator("a[href]").first();
          await firstAnchor.hover();
          hoveredAnchor = await inspectHoveredAnchor(page);
          recordFailure(failures, hoveredAnchor.color === hoveredAnchor.parentColor, `${viewport.name}: hovered anchor changed color`);
          recordFailure(failures, hoveredAnchor.textDecorationLine.includes("underline") && hoveredAnchor.textDecorationColor === hoveredAnchor.color, `${viewport.name}: hovered anchor lost its underline`);
        }

        await images.first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(100);
        await page.screenshot({
          path: join(outputDir, `${fixture.episodeId}-${viewport.name}-first-image.png`),
          fullPage: false,
        });
        await page.locator(".related-heading").scrollIntoViewIfNeeded();
        await page.waitForTimeout(100);
        await page.screenshot({
          path: join(outputDir, `${fixture.episodeId}-${viewport.name}-related.png`),
          fullPage: false,
        });
        results.push({
          audit,
          episodeId: fixture.episodeId,
          failures,
          hoveredAnchor,
          state,
          viewport,
        });
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        results.push({ episodeId: fixture.episodeId, viewport, audit, failures });
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}

const report = {
  apiOrigin,
  baseUrl,
  targets: fixtures.map((fixture) => ({
    episodeId: fixture.episodeId,
    projectedHrefCount: fixture.projectedHrefCount,
    projectedImageCount: fixture.projectedImageCount,
    workspaceReady: fixture.workspaceReady,
  })),
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({
  outputDir,
  passed: results.filter((result) => result.failures.length === 0).length,
  total: results.length,
  failures: results.flatMap((result) => result.failures),
}, null, 2));
if (results.some((result) => result.failures.length > 0)) process.exitCode = 1;
