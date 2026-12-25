#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  PODCAST_DETAIL_FIXTURE_ID,
  createPodcastDetailAudit,
  createPodcastDetailFixture,
  installPodcastDetailFixtureRoutes,
} from "./podcast-detail-fixture.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const themeOnly = process.env.UI_LAB_THEME_ONLY || "";
const podcastId = PODCAST_DETAIL_FIXTURE_ID;
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-podcast-detail-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
].filter(viewport => !process.env.UI_LAB_WIDTHS || process.env.UI_LAB_WIDTHS.split(",").map(Number).includes(viewport.width));

const geometry = {
  320: { hero: [0, 0, 320, 265], cover: [16, 48, 80, 80], disclosure: [16, 188, 288, 20], actions: [16, 217, 288, 48], row: [0, 277, 320, 124], more: [44, 124], dockTop: 40, scrim: 88 },
  390: { hero: [0, 0, 390, 265], cover: [16, 48, 80, 80], disclosure: [16, 188, 358, 20], actions: [16, 217, 358, 48], row: [0, 277, 390, 124], more: [44, 124], dockTop: 40, scrim: 88 },
  768: { hero: [0, 0, 768, 313], cover: [24, 64, 112, 112], disclosure: [24, 236, 720, 20], actions: [24, 265, 720, 48], row: [24, 325, 720, 118], more: [57, 116], dockTop: 48, scrim: 96 },
  1024: { hero: [176, 0, 848, 353], cover: [200, 64, 144, 144], disclosure: [200, 276, 800, 20], actions: [200, 305, 800, 48], row: [200, 425, 800, 118], more: [57, 116], dockTop: 48, scrim: 96 },
  1440: { hero: [176, 0, 1264, 353], cover: [200, 64, 144, 144], disclosure: [200, 276, 1216, 20], actions: [200, 305, 1216, 48], row: [200, 425, 1216, 118], more: [57, 116], dockTop: 48, scrim: 96 },
};

function pushIf(failures, condition, message) {
  if (condition) failures.push(message);
}

function closeEnough(actual, expected, tolerance = 1) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function assertRect(failures, name, actual, expected, tolerance = 1) {
  if (!actual) {
    failures.push(`${name}: missing`);
    return;
  }
  for (const [key, value] of [["x", expected[0]], ["y", expected[1]], ["width", expected[2]], ["height", expected[3]]]) {
    if (!closeEnough(actual[key], value, tolerance)) failures.push(`${name}.${key}: ${actual[key]} instead of ${value}`);
  }
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(180);
}

async function readPageState(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element || getComputedStyle(element).display === "none") return null;
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height, top: value.top, right: value.right, bottom: value.bottom };
    };
    const visibleButtons = [...document.querySelectorAll(".podcast-detail-actions button")].filter((button) => {
      const value = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return value.width > 0 && value.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    });
    const actionStyle = (selector) => {
      const element = [...document.querySelectorAll(selector)].find((candidate) => {
        const value = candidate.getBoundingClientRect();
        const style = getComputedStyle(candidate);
        return value.width > 0 && value.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      });
      if (!element) return null;
      const style = getComputedStyle(element);
      const textNode = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      const textRange = textNode ? document.createRange() : null;
      if (textRange && textNode) textRange.selectNodeContents(textNode);
      return {
        background: style.backgroundColor,
        borderColor: style.borderColor,
        borderWidth: style.borderWidth,
        color: style.color,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        textHeight: textRange?.getBoundingClientRect().height || 0,
        transitionProperty: style.transitionProperty,
        iconClass: element.querySelector("svg")?.getAttribute("class") || "",
      };
    };
    return {
      theme: document.documentElement.dataset.theme || "",
      viewport: {
        innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: window.visualViewport?.width || innerWidth,
      },
      hero: rect(".podcast-detail-hero"),
      heroStyle: (() => {
        const hero = document.querySelector(".podcast-detail-hero");
        if (!hero) return null;
        const style = getComputedStyle(hero);
        const before = getComputedStyle(hero, "::before");
        const after = getComputedStyle(hero, "::after");
        return {
          backgroundColor: style.backgroundColor,
          borderBottomWidth: style.borderBottomWidth,
          backgroundImage: style.backgroundImage,
          beforeBackground: before.backgroundColor,
          beforeMaskSize: before.maskSize || before.webkitMaskSize,
          beforeOpacity: before.opacity,
          afterBackground: after.backgroundImage,
          afterOpacity: after.opacity,
        };
      })(),
      bodyStyle: {
        background: getComputedStyle(document.body).backgroundColor,
        color: getComputedStyle(document.body).color,
      },
      topbarStyle: (() => {
        const element = document.querySelector(".podcast-detail-topbar");
        if (!element) return null;
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          backdropFilter: style.backdropFilter,
          pointerEvents: style.pointerEvents,
        };
      })(),
      cover: rect(".podcast-detail-identity > img, .podcast-detail-cover-placeholder"),
      author: (() => {
        const element = document.querySelector(".podcast-detail-author");
        const icon = element?.querySelector("svg");
        if (!element || !icon) return null;
        const elementRect = element.getBoundingClientRect();
        const iconRect = icon.getBoundingClientRect();
        const elementStyle = getComputedStyle(element);
        return {
          rect: { width: elementRect.width, height: elementRect.height },
          iconRect: { width: iconRect.width, height: iconRect.height },
          iconClass: icon.getAttribute("class") || "",
          fontSize: elementStyle.fontSize,
          fontWeight: elementStyle.fontWeight,
          lineHeight: elementStyle.lineHeight,
          color: elementStyle.color,
        };
      })(),
      disclosure: rect(".podcast-detail-description-toggle"),
      disclosureStyle: (() => {
        const element = document.querySelector(".podcast-detail-description-toggle");
        const icon = element?.querySelector("svg");
        if (!element || !icon) return null;
        const elementStyle = getComputedStyle(element);
        const iconStyle = getComputedStyle(icon);
        return {
          ariaExpanded: element.getAttribute("aria-expanded"),
          background: elementStyle.backgroundColor,
          borderRadius: elementStyle.borderRadius,
          opacity: elementStyle.opacity,
          transform: elementStyle.transform,
          transitionDuration: elementStyle.transitionDuration,
          transitionProperty: elementStyle.transitionProperty,
          iconColor: iconStyle.color,
          iconTransform: iconStyle.transform,
        };
      })(),
      description: rect(".podcast-detail-description"),
      descriptionStyle: (() => {
        const element = document.querySelector(".podcast-detail-description");
        if (!element) return null;
        const style = getComputedStyle(element);
        return {
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          color: style.color,
          whiteSpace: style.whiteSpace,
          text: element.textContent || "",
        };
      })(),
      descriptionHasOverflow: (() => {
        const description = document.querySelector(".podcast-detail-description");
        return description ? description.scrollHeight > description.clientHeight + 1 : false;
      })(),
      title: rect(".podcast-detail-identity h1"),
      titleColor: (() => {
        const element = document.querySelector(".podcast-detail-identity h1");
        return element ? getComputedStyle(element).color : "";
      })(),
      actions: rect(".podcast-detail-actions"),
      toolbar: rect(".podcast-detail-toolbar"),
      firstRow: rect(".podcast-detail-episode"),
      rowContentHeight: Math.max(rect(".podcast-row-copy")?.height || 0, rect(".podcast-row-placeholder")?.height || 0),
      firstMore: rect(".podcast-row-more"),
      firstTitle: document.querySelector(".podcast-detail-episode h2")?.textContent?.trim() || "",
      visibleActionButtons: visibleButtons.length,
      actionStyles: {
        followed: actionStyle(".podcast-followed"),
        star: actionStyle(".podcast-star"),
        add: actionStyle(".podcast-add-list"),
        pull: actionStyle(".podcast-pull-latest, .podcast-detail-action-mobile button:first-child"),
      },
      scrim: rect(".dashboard-scroll-scrim"),
    };
  });
}

async function runDarkThemeViewport(browser, viewport, fixture) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    colorScheme: "dark",
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const failures = [];
  const audit = createPodcastDetailAudit(fixture);
  try {
    await page.addInitScript(() => {
      localStorage.setItem("shengzhi-theme", "dark");
      localStorage.setItem("shengzhi-locale", "zh");
    });
    await installPodcastDetailFixtureRoutes(page, fixture, audit);
    await page.goto(new URL(`/dashboard/podcasts/${podcastId}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".podcast-detail-episode");
    await settle(page);

    const expected = geometry[viewport.width];
    const initial = await readPageState(page);
    assertRect(failures, `${viewport.name}/dark-hero`, initial.hero, expected.hero);
    assertRect(failures, `${viewport.name}/dark-actions`, initial.actions, expected.actions);
    pushIf(failures, initial.theme !== "dark", `${viewport.name}: dark theme did not hydrate`);
    pushIf(failures, initial.viewport.scrollWidth !== initial.viewport.clientWidth, `${viewport.name}: dark horizontal overflow ${initial.viewport.scrollWidth - initial.viewport.clientWidth}px`);
    pushIf(failures, !initial.heroStyle?.backgroundImage.includes("rgba(27, 23, 36, 0.94)") || !initial.heroStyle.backgroundImage.includes("rgb(93, 71, 95)"), `${viewport.name}: dark Hero gradient drifted: ${initial.heroStyle?.backgroundImage}`);
    pushIf(failures, initial.heroStyle?.beforeBackground !== "rgb(185, 159, 186)" || initial.heroStyle.beforeOpacity !== "0.15" || initial.heroStyle.afterOpacity !== "0.78", `${viewport.name}: dark Hero texture/wash drifted: ${JSON.stringify(initial.heroStyle)}`);
    pushIf(failures, !initial.heroStyle?.afterBackground.includes("rgba(27, 23, 36, 0.94)"), `${viewport.name}: dark Hero wash lost the primary gradient`);
    pushIf(failures, initial.bodyStyle?.background !== "rgb(18, 16, 25)" || initial.bodyStyle.color !== "rgb(251, 250, 247)", `${viewport.name}: dark canvas/text tokens drifted: ${JSON.stringify(initial.bodyStyle)}`);
    pushIf(failures, initial.titleColor !== "rgb(251, 250, 247)" || initial.descriptionStyle?.color !== "rgb(184, 177, 196)", `${viewport.name}: dark Hero text is not readable`);
    pushIf(failures, initial.topbarStyle?.background !== "rgba(0, 0, 0, 0)" || initial.topbarStyle.backdropFilter !== "none" || initial.topbarStyle.pointerEvents !== "none", `${viewport.name}: dark podcast topbar painted an opaque status strip: ${JSON.stringify(initial.topbarStyle)}`);
    pushIf(failures, !initial.actionStyles.followed?.background.includes("/ 0.55") || initial.actionStyles.followed?.borderWidth !== "1px", `${viewport.name}: dark Followed action drifted`);

    await page.screenshot({ path: join(outputDir, `${viewport.name}-dark-initial.png`), fullPage: false });
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(220);
    const docked = await readPageState(page);
    pushIf(failures, !docked.actions || !closeEnough(docked.actions.top, expected.dockTop), `${viewport.name}: dark sticky actions docked at ${docked.actions?.top}`);
    pushIf(failures, !docked.scrim || !closeEnough(docked.scrim.height, expected.scrim), `${viewport.name}: dark docked Scrim is ${docked.scrim?.height}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(220);
    const restored = await readPageState(page);
    pushIf(failures, restored.scrim && restored.scrim.height > 0.5, `${viewport.name}: dark Scrim remained after returning to top`);
    pushIf(failures, audit.refresh.length !== 0 || audit.podcastState.length !== 0 || audit.listMutations.length !== 0, `${viewport.name}: dark visual pass caused a mutation`);
    pushIf(failures, audit.audioRequests.length !== 0 || audit.processRequests.length !== 0 || audit.forbiddenRequests.length !== 0, `${viewport.name}: dark visual pass requested forbidden resources`);
    return { scenario: "dark-theme", viewport, failures, audit, initial, docked, restored };
  } finally {
    await context.close();
  }
}

async function exerciseDetailSelects(page, viewport, failures) {
  const triggers = page.locator('.podcast-detail-select-trigger[role="combobox"]');
  pushIf(failures, await triggers.count() !== 2, `${viewport.name}: expected two custom comboboxes`);
  const triggerState = await triggers.evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      icons: [...element.querySelectorAll("svg")].map((icon) => icon.getAttribute("class") || ""),
    };
  }));
  for (const [index, state] of triggerState.entries()) {
    pushIf(failures, !closeEnough(state.height, 40), `${viewport.name}: combobox ${index} height is ${state.height}`);
    if (viewport.width >= 1024) pushIf(failures, !closeEnough(state.width, 128), `${viewport.name}: combobox ${index} width is ${state.width}`);
    pushIf(failures, !state.icons.at(-1)?.includes("lucide-chevron-down"), `${viewport.name}: combobox ${index} lost its trailing chevron`);
  }
  pushIf(failures, !triggerState[0]?.icons[0]?.includes("lucide-filter"), `${viewport.name}: Filter lost its funnel icon`);
  pushIf(failures, !triggerState[1]?.icons[0]?.includes("lucide-arrow-down-wide-narrow"), `${viewport.name}: Sort lost its ordering icon`);

  const filterTrigger = triggers.nth(0);
  await filterTrigger.click();
  const filterList = page.locator('.podcast-detail-select-listbox[data-state="open"]');
  await filterList.waitFor({ state: "visible" });
  await page.waitForTimeout(170);
  const filterState = await filterList.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const options = [...element.querySelectorAll('[role="option"]')];
    return {
      width: rect.width,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      optionCount: options.length,
      selectedCount: options.filter((option) => option.getAttribute("aria-selected") === "true").length,
      text: element.textContent || "",
    };
  });
  pushIf(failures, !closeEnough(filterState.width, 130) || !closeEnough(filterState.height, 74), `${viewport.name}: Filter listbox is ${filterState.width}×${filterState.height}`);
  pushIf(failures, filterState.optionCount !== 2 || filterState.selectedCount !== 1, `${viewport.name}: Filter listbox options/selection drifted`);
  pushIf(failures, /Pending|待处理|By title|按标题/.test(filterState.text), `${viewport.name}: removed Filter/Sort options returned`);
  pushIf(failures, filterState.left < -0.5 || filterState.right > viewport.width + 0.5, `${viewport.name}: Filter listbox exceeds visual width`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-filter-open.png`), fullPage: false });
  await filterList.getByRole("option").nth(1).click();
  await page.waitForFunction(() => /Ready|已就绪/.test(document.querySelectorAll('.podcast-detail-select-trigger span')[0]?.textContent || ""));
  await filterTrigger.click();
  await page.locator('.podcast-detail-select-listbox[data-state="open"]').waitFor({ state: "visible" });
  await page.locator('.podcast-detail-select-listbox[data-state="open"]').getByRole("option").first().click();
  await page.waitForFunction(() => /All|全部/.test(document.querySelectorAll('.podcast-detail-select-trigger span')[0]?.textContent || ""));

  const sortTrigger = triggers.nth(1);
  await sortTrigger.click();
  const sortList = page.locator('.podcast-detail-select-listbox[data-state="open"]');
  await sortList.waitFor({ state: "visible" });
  await page.waitForTimeout(170);
  const sortText = await sortList.textContent();
  pushIf(failures, /By title|按标题|Pending|待处理/.test(sortText || ""), `${viewport.name}: Sort contains an extra option`);
  await page.keyboard.press("Escape");
  await page.locator('.podcast-detail-select-listbox[data-state="closed"]').waitFor({ state: "attached" });
  await sortList.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.match(/Episode sort order|节目排序/));
}

async function exerciseFollowRoundTrip(page, viewport, failures, audit) {
  const trigger = page.locator(".podcast-followed");
  const writesBefore = audit.podcastState.length;
  const openDialog = async () => {
    await trigger.click();
    const dialog = page.getByRole("alertdialog", { name: /Unfollow podcast|取消关注播客/ });
    await dialog.waitFor({ state: "visible" });
    await page.waitForTimeout(170);
    return dialog;
  };
  const checkDialog = async (dialog, label) => {
    const state = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const active = document.activeElement;
      return {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
        role: element.getAttribute("role"),
        modal: element.getAttribute("aria-modal"),
        activeText: active?.textContent?.trim() || "",
        visualWidth: window.visualViewport?.width || innerWidth,
        visualOffsetLeft: window.visualViewport?.offsetLeft || 0,
      };
    });
    const expectedWidth = viewport.width <= 600 ? viewport.width - 32 : 512;
    pushIf(failures, state.role !== "alertdialog" || state.modal !== "true", `${viewport.name}/${label}: Unfollow layer lost alertdialog/modal semantics`);
    pushIf(failures, !closeEnough(state.rect.width, expectedWidth) || !closeEnough(state.rect.height, 246), `${viewport.name}/${label}: Unfollow dialog is ${state.rect.width}×${state.rect.height}`);
    pushIf(failures, state.rect.x < state.visualOffsetLeft - 0.5 || state.rect.right > state.visualOffsetLeft + state.visualWidth + 0.5, `${viewport.name}/${label}: Unfollow dialog exceeds the visual viewport`);
    pushIf(failures, !/Cancel|取消/.test(state.activeText), `${viewport.name}/${label}: Cancel did not receive initial focus`);
    await page.keyboard.press("Tab");
    pushIf(failures, !/Unfollow|取消关注/.test(await page.evaluate(() => document.activeElement?.textContent?.trim() || "")), `${viewport.name}/${label}: forward focus did not wrap to Unfollow`);
    await page.keyboard.press("Shift+Tab");
    pushIf(failures, !/Cancel|取消/.test(await page.evaluate(() => document.activeElement?.textContent?.trim() || "")), `${viewport.name}/${label}: backward focus did not wrap to Cancel`);
  };
  const checkDismissed = async (label) => {
    const presence = page.locator(".podcast-unfollow-dialog");
    await page.waitForFunction(() => document.querySelector(".podcast-unfollow-dialog")?.getAttribute("data-state") === "closed");
    await presence.waitFor({ state: "detached", timeout: 1_000 });
    await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-followed"), null, { timeout: 1_000 }).catch(() => {});
    pushIf(failures, audit.podcastState.length !== writesBefore, `${viewport.name}/${label}: dismissal mutated podcast state`);
    pushIf(failures, !await trigger.evaluate((element) => document.activeElement === element), `${viewport.name}/${label}: focus did not return to Followed`);
  };

  let dialog = await openDialog();
  await checkDialog(dialog, "cancel");
  await dialog.getByRole("button", { name: /Cancel|取消$/ }).click();
  await checkDismissed("cancel");

  dialog = await openDialog();
  await page.keyboard.press("Escape");
  await checkDismissed("escape");

  dialog = await openDialog();
  await page.locator(".podcast-unfollow-layer").click({ position: { x: 2, y: 2 } });
  await checkDismissed("backdrop");

  dialog = await openDialog();
  await dialog.getByRole("button", { name: /Unfollow|取消关注/ }).click();
  // The 150ms exit can finish between polling frames under a busy browser.
  await page.waitForFunction(() => document.querySelector(".podcast-unfollow-dialog")?.getAttribute("data-state") !== "open");
  await page.locator(".podcast-unfollow-dialog").waitFor({ state: "detached", timeout: 1_000 });
  await page.waitForFunction(() => /Follow|关注/.test(document.querySelector(".podcast-followed")?.textContent || "") && !/Followed|已关注/.test(document.querySelector(".podcast-followed")?.textContent || ""));
  const unfollowWrite = audit.podcastState.at(-1);
  pushIf(failures, JSON.stringify(unfollowWrite) !== JSON.stringify({ following: false }), `${viewport.name}: Unfollow wrote ${JSON.stringify(unfollowWrite)}`);

  await trigger.click();
  await page.waitForFunction(() => /Followed|已关注/.test(document.querySelector(".podcast-followed")?.textContent || ""));
  const followWrite = audit.podcastState.at(-1);
  pushIf(failures, JSON.stringify(followWrite) !== JSON.stringify({ following: true }), `${viewport.name}: Follow wrote ${JSON.stringify(followWrite)}`);
  pushIf(failures, audit.podcastState.length !== writesBefore + 2, `${viewport.name}: Follow round trip sent ${audit.podcastState.length - writesBefore} writes`);
  return { unfollowWrite, followWrite };
}

async function exerciseEpisodeSearch(page, viewport, failures) {
  const toolbar = page.locator(".podcast-detail-toolbar");
  const wasHidden = await toolbar.evaluate((element) => getComputedStyle(element).display === "none");
  if (wasHidden) {
    await page.locator(".podcast-detail-action-mobile button").last().click();
    await toolbar.waitFor({ state: "visible" });
  }
  const input = page.locator(".podcast-detail-search input");
  const submit = page.locator(".podcast-search-submit");
  const titles = () => page.locator(".podcast-detail-episode h2").allTextContents();
  const initialTitles = await titles();

  await input.fill("  MATRIX-TITLE-TOKEN  ");
  await page.waitForTimeout(60);
  pushIf(failures, JSON.stringify(await titles()) !== JSON.stringify(initialTitles), `${viewport.name}: draft search filtered before submit`);
  pushIf(failures, await submit.getAttribute("aria-busy") !== "false", `${viewport.name}: draft search entered loading state`);

  await submit.click();
  await page.waitForTimeout(170);
  const loading = await submit.evaluate((button) => {
    const style = getComputedStyle(button);
    const icon = button.querySelector("svg");
    const iconStyle = icon ? getComputedStyle(icon) : null;
    return {
      disabled: button.disabled,
      opacity: style.opacity,
      busy: button.getAttribute("aria-busy"),
      iconClass: icon?.getAttribute("class") || "",
      animationName: iconStyle?.animationName || "",
      animationDuration: iconStyle?.animationDuration || "",
      animationIterationCount: iconStyle?.animationIterationCount || "",
      animationTimingFunction: iconStyle?.animationTimingFunction || "",
    };
  });
  pushIf(failures, !loading.disabled || !closeEnough(Number(loading.opacity), 0.5, 0.015) || loading.busy !== "true", `${viewport.name}: submitted search disabled/loading surface drifted: ${JSON.stringify(loading)}`);
  pushIf(failures, !loading.iconClass.includes("lucide-loader-circle") || loading.animationName !== "podcast-search-spin" || loading.animationDuration !== "1s" || loading.animationIterationCount !== "infinite" || loading.animationTimingFunction !== "linear", `${viewport.name}: submitted search spinner drifted: ${JSON.stringify(loading)}`);
  pushIf(failures, JSON.stringify(await titles()) !== JSON.stringify(initialTitles), `${viewport.name}: results changed before the reference loading interval completed`);
  await page.waitForFunction(() => !document.querySelector(".podcast-search-submit")?.hasAttribute("disabled"));
  const positiveTitles = await titles();
  pushIf(failures, positiveTitles.length !== 1 || !positiveTitles[0]?.toLocaleLowerCase().includes("matrix-title-token"), `${viewport.name}: title search returned ${JSON.stringify(positiveTitles)}`);

  await input.fill("matrix-description-only");
  await input.press("Enter");
  pushIf(failures, await submit.getAttribute("aria-busy") !== "true", `${viewport.name}: Enter did not start the search loading state`);
  await page.waitForFunction(() => !document.querySelector(".podcast-search-submit")?.hasAttribute("disabled"));
  pushIf(failures, await page.locator(".podcast-detail-episode").count() !== 0, `${viewport.name}: description-only query produced a false-positive episode`);

  await input.fill("");
  await submit.click();
  await page.waitForFunction(() => !document.querySelector(".podcast-search-submit")?.hasAttribute("disabled"));
  pushIf(failures, JSON.stringify(await titles()) !== JSON.stringify(initialTitles), `${viewport.name}: clearing search did not restore the episode list`);
  if (wasHidden) {
    await page.locator(".podcast-detail-action-mobile button").last().click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".podcast-detail-toolbar")).display === "none");
  }
  return { initialTitles, positiveTitles, loading };
}

async function runViewport(browser, viewport, fixture) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const failures = [];
  const audit = createPodcastDetailAudit(fixture);
  try {
    await installPodcastDetailFixtureRoutes(page, fixture, audit);
    await page.goto(new URL(`/dashboard/podcasts/${podcastId}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".podcast-detail-episode");
    await settle(page);

    const expected = geometry[viewport.width];
    const initial = await readPageState(page);
    assertRect(failures, `${viewport.name}/hero`, initial.hero, expected.hero);
    assertRect(failures, `${viewport.name}/cover`, initial.cover, expected.cover);
    assertRect(failures, `${viewport.name}/disclosure`, initial.disclosure, expected.disclosure);
    assertRect(failures, `${viewport.name}/actions`, initial.actions, expected.actions);
    assertRect(failures, `${viewport.name}/first-row`, initial.firstRow, [...expected.row.slice(0, 3), initial.rowContentHeight + (viewport.width < 640 ? 24 : 26)]);
    pushIf(failures, !initial.firstMore || !closeEnough(initial.firstMore.width, expected.more[0]) || !closeEnough(initial.firstMore.height, (initial.firstRow.height - (viewport.width < 640 ? 0 : 2))), `${viewport.name}: first More is ${JSON.stringify(initial.firstMore)}`);
    pushIf(failures, initial.firstTitle !== fixture.latest.title, `${viewport.name}: first row is not the latest library episode`);
    pushIf(failures, initial.visibleActionButtons !== 4, `${viewport.name}: expected four visible action buttons, got ${initial.visibleActionButtons}`);
    pushIf(failures, initial.viewport.scrollWidth !== initial.viewport.clientWidth, `${viewport.name}: horizontal overflow ${initial.viewport.scrollWidth - initial.viewport.clientWidth}px`);
    pushIf(failures, viewport.width >= 1024 ? !initial.toolbar : Boolean(initial.toolbar), `${viewport.name}: wrong default toolbar visibility`);
    pushIf(failures, !initial.title || initial.title.width >= expected.hero[2] / 2, `${viewport.name}: title still stretches across the hero`);
    const compactAuthor = viewport.width <= 600;
    const compactDescription = viewport.width < 1024;
    pushIf(failures, initial.author?.fontSize !== (compactAuthor ? "14px" : "16px") || initial.author?.lineHeight !== (compactAuthor ? "20px" : "24px") || initial.author?.fontWeight !== "400", `${viewport.name}: author leaf typography drifted: ${JSON.stringify(initial.author)}`);
    pushIf(failures, initial.author?.color !== "rgb(138, 132, 146)", `${viewport.name}: author leaf color is ${initial.author?.color}`);
    pushIf(failures, !initial.author?.iconClass.includes("lucide-mic") || initial.author.iconClass.includes("mic-vocal"), `${viewport.name}: author did not use the reference Mic glyph`);
    pushIf(failures, !closeEnough(initial.author?.iconRect.width, compactAuthor ? 16 : 20) || !closeEnough(initial.author?.iconRect.height, compactAuthor ? 16 : 20), `${viewport.name}: author icon rect is ${JSON.stringify(initial.author?.iconRect)}`);
    pushIf(failures, initial.descriptionStyle?.fontSize !== (compactDescription ? "14px" : "16px") || initial.descriptionStyle?.lineHeight !== (compactDescription ? "20px" : "24px") || initial.descriptionStyle?.fontWeight !== "400", `${viewport.name}: description leaf typography drifted: ${JSON.stringify(initial.descriptionStyle)}`);
    pushIf(failures, initial.descriptionStyle?.color !== "rgb(104, 100, 114)" || initial.descriptionStyle?.whiteSpace !== "normal" || initial.descriptionStyle?.text.includes("\n"), `${viewport.name}: collapsed description leaf/state drifted`);
    pushIf(failures, initial.disclosureStyle?.ariaExpanded !== "false" || initial.disclosureStyle?.background !== "rgba(0, 0, 0, 0)" || initial.disclosureStyle?.borderRadius !== "4px", `${viewport.name}: disclosure default state drifted: ${JSON.stringify(initial.disclosureStyle)}`);
    pushIf(failures, initial.disclosureStyle?.transitionDuration !== "0.15s" || !initial.disclosureStyle?.transitionProperty.includes("background-color"), `${viewport.name}: disclosure surface transition drifted`);
    pushIf(failures, initial.heroStyle?.borderBottomWidth !== "1px", `${viewport.name}: Hero lost its bottom border`);
    pushIf(failures, !initial.heroStyle?.backgroundImage.includes("105deg") || !initial.heroStyle?.backgroundImage.includes("160deg"), `${viewport.name}: Hero gradient layers drifted`);
    pushIf(failures, !initial.heroStyle?.beforeMaskSize.startsWith("132px") || initial.heroStyle?.beforeOpacity !== "0.24" || initial.heroStyle?.afterOpacity !== "0.62", `${viewport.name}: Hero ring/overlay layers drifted`);
    pushIf(failures, !initial.actionStyles.followed?.background.includes("/ 0.55") || initial.actionStyles.followed?.color !== "rgb(23, 20, 29)", `${viewport.name}: Followed does not use the reference paper surface`);
    pushIf(failures, initial.actionStyles.followed?.borderWidth !== "1px", `${viewport.name}: Followed lost its border`);
    pushIf(failures, initial.actionStyles.followed?.fontWeight !== "500" || !initial.actionStyles.followed?.iconClass.includes("lucide-list-check"), `${viewport.name}: Followed typography/icon drifted`);
    pushIf(failures, !initial.actionStyles.pull?.iconClass.includes("lucide-arrow-down-to-line"), `${viewport.name}: Pull Latest icon drifted`);
    if (viewport.width >= 1024) {
      pushIf(failures, initial.actionStyles.star?.fontWeight !== "500" || !initial.actionStyles.star?.background.includes("/ 0.55"), `${viewport.name}: secondary action surface/weight drifted`);
      pushIf(failures, Number(initial.actionStyles.star?.textHeight || 0) > 21, `${viewport.name}: Star label wrapped to ${initial.actionStyles.star?.textHeight}px`);
      pushIf(failures, initial.actionStyles.add?.fontWeight !== "500" || !initial.actionStyles.add?.iconClass.includes("lucide-import"), `${viewport.name}: Add to List typography/icon drifted`);
      pushIf(failures, initial.actionStyles.pull?.fontWeight !== "500" || initial.actionStyles.pull?.lineHeight !== "20px" || initial.actionStyles.pull?.transitionProperty.includes("all"), `${viewport.name}: Pull Latest typography/transition drifted`);
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-initial.png`), fullPage: false });

    const disclosure = page.locator(".podcast-detail-description-toggle");
    const collapsedHeroHeight = initial.hero.height;
    const disclosureBox = await disclosure.boundingBox();
    if (!disclosureBox) throw new Error("Hero disclosure has no bounding box.");
    const disclosurePoint = { x: disclosureBox.x + disclosureBox.width / 2, y: disclosureBox.y + disclosureBox.height / 2 };
    await page.mouse.move(disclosurePoint.x, disclosurePoint.y);
    if (viewport.width >= 1024) {
      await disclosure.hover();
      await page.waitForFunction(() => {
        const icon = document.querySelector(".podcast-detail-description-toggle svg");
        return icon && Math.abs(new DOMMatrix(getComputedStyle(icon).transform).a - 1.5) < 0.005;
      });
    }
    await page.waitForTimeout(180);
    const disclosureHover = await disclosure.evaluate((button) => {
      const style = getComputedStyle(button);
      const iconStyle = getComputedStyle(button.querySelector("svg"));
      return { background: style.backgroundColor, opacity: style.opacity, transform: style.transform, iconTransform: iconStyle.transform };
    });
    await page.mouse.down();
    const disclosureDown = await disclosure.evaluate((button) => ({ opacity: getComputedStyle(button).opacity, transform: getComputedStyle(button).transform }));
    await page.mouse.up();
    await page.waitForTimeout(180);
    const expandedState = await page.evaluate(() => {
      const hero = document.querySelector(".podcast-detail-hero");
      const description = document.querySelector(".podcast-detail-description");
      const button = document.querySelector(".podcast-detail-description-toggle");
      const icon = button?.querySelector("svg");
      return {
        heroHeight: hero?.getBoundingClientRect().height || 0,
        heroScrollTop: hero?.scrollTop || 0,
        ariaExpanded: button?.getAttribute("aria-expanded"),
        background: button ? getComputedStyle(button).backgroundColor : "",
        iconTransform: icon ? getComputedStyle(icon).transform : "",
        descriptionText: description?.textContent || "",
        descriptionWhiteSpace: description ? getComputedStyle(description).whiteSpace : "",
      };
    });
    pushIf(failures, viewport.width >= 1024 && (disclosureHover.background === "rgba(0, 0, 0, 0)" || !closeEnough(Number(disclosureHover.iconTransform.slice(7).split(",")[0]), 1.5, 0.005)), `${viewport.name}: disclosure hover surface/Chevron scale did not match reference: ${JSON.stringify(disclosureHover)}`);
    pushIf(failures, disclosureHover.opacity !== "1" || disclosureHover.transform !== "none" || disclosureDown.opacity !== "1" || disclosureDown.transform !== "none", `${viewport.name}: disclosure hover/down changed opacity or geometry`);
    pushIf(failures, expandedState.ariaExpanded !== "true" || !expandedState.descriptionText.includes("\n") || expandedState.descriptionWhiteSpace !== "pre-wrap", `${viewport.name}: Hero disclosure did not expose the expanded paragraph state`);
    pushIf(failures, expandedState.heroScrollTop !== 0, `${viewport.name}: disclosure activation scrolled the Hero by ${expandedState.heroScrollTop}px`);
    pushIf(failures, initial.descriptionHasOverflow && expandedState.heroHeight <= collapsedHeroHeight, `${viewport.name}: truncated description did not grow the Hero`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-disclosure-expanded-hover.png`), fullPage: false });
    await page.mouse.move(Math.max(1, viewport.width - 2), Math.max(1, viewport.height - 2));
    await page.waitForTimeout(180);
    const selectedStyle = await disclosure.evaluate((button) => ({ background: getComputedStyle(button).backgroundColor, iconTransform: getComputedStyle(button.querySelector("svg")).transform }));
    pushIf(failures, selectedStyle.background !== "rgba(0, 0, 0, 0)" || selectedStyle.iconTransform === "none", `${viewport.name}: expanded selected state did not retain only the rotated Chevron`);
    const expandedDisclosureBox = await disclosure.boundingBox();
    if (!expandedDisclosureBox) throw new Error("Expanded Hero disclosure has no bounding box.");
    await page.mouse.click(expandedDisclosureBox.x + expandedDisclosureBox.width / 2, expandedDisclosureBox.y + expandedDisclosureBox.height / 2);
    await page.waitForTimeout(180);
    pushIf(failures, await disclosure.getAttribute("aria-expanded") !== "false", `${viewport.name}: second pointer activation did not collapse the description`);
    pushIf(failures, !closeEnough(await page.locator(".podcast-detail-hero").evaluate((hero) => hero.getBoundingClientRect().height), collapsedHeroHeight), `${viewport.name}: collapsed Hero did not return to baseline`);
    pushIf(failures, await page.locator(".podcast-detail-hero").evaluate((hero) => hero.scrollTop) !== 0, `${viewport.name}: pointer round trip left internal Hero scroll`);
    await disclosure.focus();
    await page.keyboard.press("Enter");
    // Enter/Space are intentionally excluded by the user's strict shortcut policy.
    pushIf(failures, await disclosure.getAttribute("aria-expanded") !== "false", `${viewport.name}: unassigned Enter activated the description`);
    await page.keyboard.press("Space");
    pushIf(failures, await disclosure.getAttribute("aria-expanded") !== "false", `${viewport.name}: unassigned Space activated the description`);

    if (viewport.width >= 1024) {
      const star = page.locator(".podcast-star");
      const initiallyStarred = await star.getAttribute("aria-pressed") === "true";
      const defaultStyle = await star.evaluate((button) => {
        const style = getComputedStyle(button);
        const rect = button.getBoundingClientRect();
        return { background: style.backgroundColor, borderColor: style.borderColor, color: style.color, opacity: style.opacity, transform: style.transform, transitionDuration: style.transitionDuration, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
      });
      const box = await star.boundingBox();
      if (!box) throw new Error("Star has no bounding box.");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(170);
      const hoverStyle = await star.evaluate((button) => ({ background: getComputedStyle(button).backgroundColor, color: getComputedStyle(button).color, opacity: getComputedStyle(button).opacity, transform: getComputedStyle(button).transform }));
      await page.mouse.down();
      const downStyle = await star.evaluate((button) => ({ opacity: getComputedStyle(button).opacity, transform: getComputedStyle(button).transform }));
      await page.mouse.up();
      await page.waitForFunction((expected) => document.querySelector(".podcast-star")?.getAttribute("aria-pressed") === expected, String(!initiallyStarred));
      if (initiallyStarred) {
        await star.click();
        await page.waitForFunction(() => document.querySelector(".podcast-star")?.getAttribute("aria-pressed") === "true");
      }
      const selectedStyle = await star.evaluate((button) => ({ borderColor: getComputedStyle(button).borderColor, color: getComputedStyle(button).color, fill: getComputedStyle(button.querySelector("svg")).fill }));
      if (!initiallyStarred) {
        await star.click();
        await page.waitForFunction(() => document.querySelector(".podcast-star")?.getAttribute("aria-pressed") === "false");
      }
      pushIf(failures, defaultStyle.transitionDuration.split(", ").some((duration) => duration !== "0.15s"), `${viewport.name}: Star transition is ${defaultStyle.transitionDuration}`);
      pushIf(failures, hoverStyle.background === defaultStyle.background || hoverStyle.color !== defaultStyle.color, `${viewport.name}: Star hover did not change only its background`);
      pushIf(failures, downStyle.opacity !== "1" || downStyle.transform !== "none", `${viewport.name}: Star pointer-down changed opacity/transform`);
      pushIf(failures, selectedStyle.color !== defaultStyle.color || selectedStyle.borderColor !== defaultStyle.borderColor || selectedStyle.fill === "none", `${viewport.name}: selected Star changed the neutral control instead of only filling its glyph (${JSON.stringify({ defaultStyle, selectedStyle })})`);
      pushIf(failures, audit.podcastState.length !== 2 || audit.podcastState.some((write) => Object.keys(write).join() !== "starred"), `${viewport.name}: Star round trip sent unexpected state requests ${JSON.stringify(audit.podcastState)}`);

      const addTrigger = page.locator(".podcast-add-list");
      const openList = async () => {
        await addTrigger.click();
        await page.locator(".episode-list-dialog").waitFor({ state: "visible" });
        const text = await page.locator(".episode-list-dialog").textContent();
        pushIf(failures, !text?.includes(fixture.detail.title), `${viewport.name}: podcast list dialog lost podcast identity`);
      };
      await openList();
      await page.locator(".episode-list-cancel").click();
      await page.locator(".episode-list-dialog").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-add-list"));
      await openList();
      await page.keyboard.press("Escape");
      await page.locator(".episode-list-dialog").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-add-list"));
      await openList();
      await page.locator(".episode-list-dialog-backdrop").click({ position: { x: 1, y: 1 } });
      await page.locator(".episode-list-dialog").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-add-list"));
      pushIf(failures, audit.listMutations.length !== 0, `${viewport.name}: cancel paths mutated podcast list membership`);
      pushIf(failures, await page.evaluate(() => !document.activeElement?.classList.contains("podcast-add-list")), `${viewport.name}: list dismissal did not restore Add to List focus`);
    } else {
      const filterTrigger = page.locator(".podcast-detail-action-mobile button").filter({ has: page.locator("svg") }).last();
      await filterTrigger.click();
      await page.locator(".podcast-detail-toolbar.is-open").waitFor({ state: "visible" });
      const openFilters = await readPageState(page);
      const expectedWidth = viewport.width <= 600 ? viewport.width - 34 : viewport.width - 48;
      pushIf(failures, !openFilters.toolbar || !closeEnough(openFilters.toolbar.width, expectedWidth), `${viewport.name}: compact filter width is ${openFilters.toolbar?.width}`);
      pushIf(failures, !openFilters.toolbar || !closeEnough(openFilters.toolbar.height, 88), `${viewport.name}: compact filter height is ${openFilters.toolbar?.height}`);
    }

    await exerciseDetailSelects(page, viewport, failures);

    if (viewport.width < 1024) {
      const filterTrigger = page.locator(".podcast-detail-action-mobile button").last();
      await filterTrigger.click();
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".podcast-detail-toolbar")).display === "none");
    }

    const follow = await exerciseFollowRoundTrip(page, viewport, failures, audit);
    const search = await exerciseEpisodeSearch(page, viewport, failures);

    const more = page.locator(".podcast-more-trigger");
    await more.click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ state: "visible" });
    await page.waitForTimeout(170);
    const menuState = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const items = [...element.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')];
      return {
        width: rect.width,
        height: rect.height,
        items: items.length,
        right: rect.right,
        left: rect.left,
        center: rect.left + rect.width / 2,
        text: items.map((item) => item.textContent?.trim() || ""),
        icons: items.map((item) => [...item.querySelectorAll("svg")].map((icon) => icon.getAttribute("class") || "")),
        separatorCount: element.querySelectorAll('[role="separator"]').length,
        state: element.getAttribute("data-state"),
      };
    });
    const moreBox = await more.boundingBox();
    pushIf(failures, menuState.items !== 4, `${viewport.name}: podcast More has ${menuState.items} items`);
    pushIf(failures, menuState.separatorCount !== 1 || menuState.state !== "open", `${viewport.name}: podcast More structure/state drifted`);
    pushIf(failures, !/Notification|更新提醒/.test(menuState.text[0]) || !/Enable|Disable|启用|停用/.test(menuState.text[0]), `${viewport.name}: Notification action/meta drifted`);
    pushIf(failures, !/^RSS(?:Copy|复制)/.test(menuState.text[1].replace(/\s/g, "")), `${viewport.name}: RSS action/meta drifted`);
    pushIf(failures, !/Share|分享/.test(menuState.text[2]) || !/Original Link|原始链接/.test(menuState.text[3]), `${viewport.name}: Share/Original Link drifted`);
    pushIf(failures, !menuState.icons[0]?.[0]?.includes("lucide-square-check-big") || !menuState.icons[1]?.[0]?.includes("lucide-rss") || !menuState.icons[3]?.[0]?.includes("lucide-compass") || !menuState.icons[3]?.at(-1)?.includes("lucide-square-arrow-out-up-right"), `${viewport.name}: podcast More icons drifted`);
    pushIf(failures, !moreBox || !closeEnough(menuState.center, moreBox.x + moreBox.width / 2), `${viewport.name}: podcast More is not centered on its trigger`);
    pushIf(failures, menuState.left < -0.5 || menuState.right > viewport.width + 0.5, `${viewport.name}: podcast More exceeds viewport`);
    if (viewport.width >= 1024) pushIf(failures, !closeEnough(menuState.width, 240) || !closeEnough(menuState.height, 179), `${viewport.name}: desktop More is ${menuState.width}×${menuState.height}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-more-open.png`), fullPage: false });
    await page.keyboard.press("Escape");
    await page.locator('.podcast-more-menu[data-state="closed"]').waitFor({ state: "attached" });
    await menu.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-more-trigger"));

    const rowMore = page.locator(".podcast-row-more").first();
    await rowMore.click();
    await page.locator(".library-episode-control-dialog").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.locator(".library-episode-control-dialog").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("podcast-row-more"));

    const refreshTrigger = viewport.width >= 1024 ? page.locator(".podcast-pull-latest") : page.locator(".podcast-detail-action-mobile button").first();
    await page.evaluate(() => {
      window.__podcastNoticeStates = [];
      const observer = new MutationObserver(() => {
        const notice = document.querySelector('.action-notice');
        if (notice) window.__podcastNoticeStates.push({ state: notice.dataset.state, animation: getComputedStyle(notice).animationDuration });
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
      window.__podcastNoticeObserver = observer;
    });
    await refreshTrigger.click();
    const refreshBusy = await refreshTrigger.evaluate((button) => ({ disabled: button.disabled, busy: button.getAttribute("aria-busy"), animation: getComputedStyle(button.querySelector("svg")).animation }));
    pushIf(failures, !refreshBusy.disabled || refreshBusy.busy !== "true" || !refreshBusy.animation.includes("1s"), `${viewport.name}: refresh did not enter the measured spinner state ${JSON.stringify(refreshBusy)}`);
    await page.getByRole("status").filter({ hasText: /最新节目已拉取|Latest episodes fetched/ }).waitFor({ state: "visible", timeout: 10_000 });
    pushIf(failures, !(await page.locator(".podcast-detail-episode").first().innerText()).includes("Newly fetched public episode"), `${viewport.name}: refresh reported success without showing the new public episode`);
    pushIf(failures, audit.catalogScopes.some((scope) => scope !== "catalog"), `${viewport.name}: podcast catalog was filtered to library membership`);
    await page.waitForTimeout(430);
    const toast = await page.locator(".action-notice").evaluate((element) => ({ ...element.getBoundingClientRect().toJSON(), animation: getComputedStyle(element).animation, state: element.dataset.state }));
    pushIf(failures, !closeEnough(toast.x + toast.width / 2, viewport.width / 2) || !closeEnough(toast.y, viewport.width <= 639 ? 20 : 32, 4), `${viewport.name}: refresh notice does not match the reference viewport anchor ${JSON.stringify(toast)}`);
    await page.waitForFunction(() => window.__podcastNoticeStates.some((item) => item.state === 'closed'), null, { timeout: 5000 });
    const noticeStates = await page.evaluate(() => { window.__podcastNoticeObserver.disconnect(); return window.__podcastNoticeStates; });
    pushIf(failures, !noticeStates.some((item) => item.state === 'closed' && item.animation.includes('0.4s')), `${viewport.name}: toast lacks its exit animation`);
    await page.locator(".action-notice").waitFor({ state: "detached" });
    pushIf(failures, audit.refresh.length !== 1, `${viewport.name}: Pull Latest sent ${audit.refresh.length} refresh requests`);
    if (viewport.width === 390) {
      audit.refreshFailure = true;
      await refreshTrigger.click();
      await page.getByRole("status").filter({ hasText: "RSS temporarily unavailable" }).waitFor({ state: "visible" });
      pushIf(failures, await refreshTrigger.isDisabled(), `${viewport.name}: failed refresh did not unlock retry`);
      audit.refreshFailure = false;
      await refreshTrigger.click();
      await page.getByRole("status").filter({ hasText: /最新节目已拉取|Latest episodes fetched/ }).waitFor({ state: "visible" });
      pushIf(failures, await page.locator(".podcast-detail-episode").filter({ hasText: "Newly fetched public episode" }).count() !== 1, `${viewport.name}: refresh retry duplicated the newest episode`);
    }
    pushIf(failures, audit.audioRequests.length !== 0 || audit.processRequests.length !== 0, `${viewport.name}: podcast detail requested audio or processing`);
    pushIf(failures, audit.forbiddenRequests.length !== 0, `${viewport.name}: unexpected API requests ${JSON.stringify(audit.forbiddenRequests)}`);

    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(220);
    const docked = await readPageState(page);
    pushIf(failures, !docked.actions || !closeEnough(docked.actions.top, expected.dockTop), `${viewport.name}: sticky actions docked at ${docked.actions?.top}`);
    pushIf(failures, !docked.scrim || !closeEnough(docked.scrim.height, expected.scrim), `${viewport.name}: docked Scrim is ${docked.scrim?.height}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(220);
    const restored = await readPageState(page);
    assertRect(failures, `${viewport.name}/restored-actions`, restored.actions, expected.actions);
    pushIf(failures, restored.scrim && restored.scrim.height > 0.5, `${viewport.name}: Scrim remained after returning to top`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-final.png`), fullPage: false });
    return { viewport, failures, audit, initial, follow, search, menu: menuState, docked, restored };
  } catch (error) {
    failures.push(error instanceof Error ? error.stack || error.message : String(error));
    const failedState = await page.evaluate(() => ({
      active: document.activeElement?.className,
      notice: document.querySelector('.action-notice')?.textContent,
      busy: document.querySelector('.podcast-pull-latest')?.getAttribute('aria-busy'),
    })).catch(() => null);
    return { viewport, failures, audit, failedState };
  } finally {
    await context.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
}

async function runReducedMotionSearch(browser, fixture) {
  const viewport = { name: "reduced-motion-390", width: 390, height: 844 };
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const failures = [];
  const audit = createPodcastDetailAudit(fixture);
  try {
    await installPodcastDetailFixtureRoutes(page, fixture, audit);
    await page.goto(new URL(`/dashboard/podcasts/${podcastId}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".podcast-detail-episode");
    await settle(page);
    await page.locator(".podcast-detail-action-mobile button").last().click();
    const submit = page.locator(".podcast-search-submit");
    await page.locator(".podcast-detail-search input").fill("matrix-title-token");
    await submit.click();
    const loading = await submit.evaluate((button) => {
      const icon = button.querySelector("svg");
      return {
        busy: button.getAttribute("aria-busy"),
        disabled: button.disabled,
        animationName: icon ? getComputedStyle(icon).animationName : "",
      };
    });
    pushIf(failures, loading.busy !== "true" || !loading.disabled, `reduced-motion: search lost its loading semantics ${JSON.stringify(loading)}`);
    pushIf(failures, loading.animationName !== "none", `reduced-motion: spinner still animates as ${loading.animationName}`);
    await page.waitForFunction(() => !document.querySelector(".podcast-search-submit")?.hasAttribute("disabled"));
    const titles = await page.locator(".podcast-detail-episode h2").allTextContents();
    pushIf(failures, titles.length !== 1 || !titles[0]?.toLocaleLowerCase().includes("matrix-title-token"), `reduced-motion: search result changed ${JSON.stringify(titles)}`);
    pushIf(failures, audit.forbiddenRequests.length !== 0, `reduced-motion: unexpected API requests ${JSON.stringify(audit.forbiddenRequests)}`);
    return { viewport, failures, audit, loading, titles };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const fixture = createPodcastDetailFixture();
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  if (!themeOnly || themeOnly === "light") {
    for (const viewport of viewports) {
      results.push(await runViewport(browser, viewport, fixture));
      writeFileSync(join(outputDir, "report.json"), JSON.stringify({ baseUrl, results }, null, 2));
    }
    results.push(await runReducedMotionSearch(browser, fixture));
  }
  if (!themeOnly || themeOnly === "dark") {
    for (const viewport of viewports) results.push(await runDarkThemeViewport(browser, viewport, fixture));
  }
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, fixture, passed: failures.length === 0, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, podcastId, episodeCount: fixture.episodeCount, latestEpisodeId: fixture.latest.id, passed: report.passed, failures }, null, 2));
if (failures.length) process.exitCode = 1;
