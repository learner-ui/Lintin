import DOMPurify, { type Config, type DOMPurify as DOMPurifyInstance, type WindowLike } from "dompurify";

export const SHOWNOTES_ALLOWED_TAGS = [
  "a",
  "blockquote",
  "br",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "img",
  "li",
  "ol",
  "p",
  "strong",
  "ul",
] as const;

export const SHOWNOTES_ALLOWED_ATTR = [
  "href",
  "src",
  "alt",
  "target",
  "rel",
  "loading",
  "decoding",
  "referrerpolicy",
] as const;

const FORBID_TAGS = ["embed", "iframe", "math", "object", "script", "style", "svg", "template"];

const ALLOWED_TAG_SET = new Set<string>(SHOWNOTES_ALLOWED_TAGS);

const DOMPURIFY_CONFIG: Config = {
  ALLOWED_TAGS: [...SHOWNOTES_ALLOWED_TAGS],
  ALLOWED_ATTR: [...SHOWNOTES_ALLOWED_ATTR],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  FORBID_TAGS,
  FORBID_CONTENTS: FORBID_TAGS,
  KEEP_CONTENT: true,
};

let cachedNodeWindow: (WindowLike & { document: Document }) | null | undefined;
let cachedNodePurify: DOMPurifyInstance | null = null;

function getNodeDomWindow(): (WindowLike & { document: Document }) | null {
  if (cachedNodeWindow !== undefined) return cachedNodeWindow;
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    if (typeof getBuiltin !== "function") {
      cachedNodeWindow = null;
      return null;
    }
    const mod = getBuiltin("node:module") as { createRequire: (url: string) => NodeRequire };
    const req = mod.createRequire(import.meta.url);
    const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => { window: WindowLike & { document: Document } } };
    cachedNodeWindow = new JSDOM("<!DOCTYPE html><html><body></body></html>").window;
    return cachedNodeWindow;
  } catch {
    cachedNodeWindow = null;
    return null;
  }
}

export function resolveShownotesDocument(explicitDoc?: Document): Document | null {
  if (explicitDoc) return explicitDoc;
  if (typeof document !== "undefined") return document;
  return getNodeDomWindow()?.document ?? null;
}

function resolvePurify(explicitDoc?: Document): DOMPurifyInstance | null {
  const defaultView = explicitDoc?.defaultView as unknown as WindowLike | null | undefined;
  if (defaultView) {
    const instance = DOMPurify(defaultView);
    if (instance.isSupported) return instance;
  }
  if (typeof window !== "undefined") {
    if (DOMPurify.isSupported) return DOMPurify;
    const instance = DOMPurify(window as unknown as WindowLike);
    if (instance.isSupported) return instance;
  }
  if (cachedNodePurify) return cachedNodePurify;
  const nodeWin = getNodeDomWindow();
  if (!nodeWin) return null;
  const instance = DOMPurify(nodeWin);
  if (!instance.isSupported) return null;
  cachedNodePurify = instance;
  return cachedNodePurify;
}

/** Allows only https, http, and mailto URLs without embedded credentials or control characters. */
export function safeShownotesHref(value: string | null | undefined): string | null {
  const candidate = (value ?? "").trim();
  if (!/^(?:https?:\/\/|mailto:)/i.test(candidate)) return null;
  for (let i = 0; i < candidate.length; i += 1) {
    const code = candidate.charCodeAt(i);
    if (code <= 32 || code === 127) return null;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "mailto:") return null;
    if (url.username || url.password) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** Allows only https images, with the verified http -> https upgrade for imagev2.xmcdn.com. */
export function safeShownotesImageSrc(value: string | null | undefined): string | null {
  const candidate = (value ?? "").trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    const hostname = url.hostname.toLowerCase();
    if (!hostname || url.username || url.password) return null;
    if (url.protocol === "http:" && hostname === "imagev2.xmcdn.com" && (url.port === "" || url.port === "80")) {
      url.protocol = "https:";
      if (url.port === "80") url.port = "";
      return url.href;
    }
    return url.protocol === "https:" ? candidate : null;
  } catch {
    return null;
  }
}

function stripAllAttributes(element: Element) {
  for (const attr of Array.from(element.attributes)) {
    element.removeAttribute(attr.name);
  }
}

function normalizeSanitizedTree(root: DocumentFragment | Element) {
  const children = Array.from(root.childNodes);
  for (const child of children) {
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) {
      child.parentNode?.removeChild(child);
      continue;
    }
    const element = child as Element;
    const tag = element.localName.toLowerCase();
    if (!ALLOWED_TAG_SET.has(tag)) {
      element.parentNode?.removeChild(element);
      continue;
    }

    // Recursively normalize descendants first so unwrapping preserves clean children.
    normalizeSanitizedTree(element);

    if (tag === "a") {
      const href = safeShownotesHref(element.getAttribute("href"));
      if (!href) {
        const parent = element.parentNode;
        if (parent) {
          while (element.firstChild) {
            parent.insertBefore(element.firstChild, element);
          }
          parent.removeChild(element);
        }
        continue;
      }
      stripAllAttributes(element);
      element.setAttribute("href", href);
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noreferrer noopener");
      continue;
    }

    if (tag === "img") {
      const src = safeShownotesImageSrc(element.getAttribute("src"));
      if (!src) {
        element.parentNode?.removeChild(element);
        continue;
      }
      const alt = element.getAttribute("alt") ?? "";
      stripAllAttributes(element);
      element.setAttribute("src", src);
      element.setAttribute("alt", alt);
      element.setAttribute("loading", "eager");
      element.setAttribute("decoding", "async");
      element.setAttribute("referrerpolicy", "no-referrer");
      continue;
    }

    stripAllAttributes(element);
  }
}

/**
 * Sanitizes show notes HTML with DOMPurify into a detached DocumentFragment,
 * enforcing strict tag, attribute, and URL scheme allowlists.
 */
export function sanitizeShownotesToFragment(
  html: string | null | undefined,
  explicitDoc?: Document,
): { fragment: DocumentFragment; document: Document } | null {
  if (!html) return null;
  const purify = resolvePurify(explicitDoc);
  const doc = resolveShownotesDocument(explicitDoc);
  if (!purify || !doc) return null;

  const fragment = purify.sanitize(html, {
    ...DOMPURIFY_CONFIG,
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment;

  normalizeSanitizedTree(fragment);
  return { fragment, document: fragment.ownerDocument ?? doc };
}

/** Sanitizes show notes HTML with DOMPurify and returns the normalized HTML string. */
export function sanitizeShownotesHtml(html: string | null | undefined, explicitDoc?: Document): string {
  const result = sanitizeShownotesToFragment(html, explicitDoc);
  if (!result) return "";
  const container = result.document.createElement("div");
  container.appendChild(result.fragment);
  return container.innerHTML;
}
