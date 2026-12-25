import { spawn } from 'node:child_process';

// Shared Web-vs-iOS parity checks. Web runs the current .next-preview build on an isolated port with every /api
// request answered by the caller's fixture; iOS runs the formal route on the Mobile Vite server with a fake Native
// transport. Neither is an iOS device, WKWebView or user data.
export const WEB = 'http://127.0.0.1:3419', MOBILE = 'http://127.0.0.1:5174';
export const widths = [320, 390, 768, 1024, 1440];
export const viewport = width => ({ width, height: width === 320 ? 720 : width === 390 ? 844 : 900 });
export const contextOptions = width => ({ viewport: viewport(width), isMobile: width < 1024, hasTouch: width < 1024 });

export function startIsolatedWeb({ preview = true } = {}) {
  const webRoot = new URL('../../../web/', import.meta.url).pathname;
  const server = spawn('npx', ['--no-install', 'next', 'start', '-p', '3419', '-H', '127.0.0.1'], {
    cwd: webRoot, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8',
      PNLAB_PREVIEW: preview ? '1' : '0', PNLAB_API_ORIGIN: 'http://127.0.0.1:9', NODE_ENV: 'production' },
  });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  return {
    async ready() {
      for (let attempt = 0; attempt < 120; attempt++) {
        try { if ((await fetch(WEB + '/dashboard/episodes')).status < 500) return; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      throw new Error('isolated Web server did not start: ' + log.slice(-500));
    },
    stop() { server.kill('SIGTERM'); },
  };
}

export async function snapshot(page, rootSelector) {
  return page.evaluate(async selector => {
    // Presence hooks can start a transition a frame after the click; settle until nothing finite is running.
    for (let round = 0; round < 12; round++) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const running = document.getAnimations().filter(animation => animation.playState === 'running'
        && animation.effect?.getTiming().iterations !== Infinity);
      if (!running.length) break;
      await Promise.all(running.map(animation => animation.finished.catch(() => {})));
    }
    const root = document.querySelector(selector);
    const origin = root.getBoundingClientRect();
    const LAYERS = '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]';
    const layers = [...new Set(document.querySelectorAll(LAYERS))].filter(el => !root.contains(el) && !el.parentElement?.closest(LAYERS));
    const globalClasses = el => String(el.className?.baseVal ?? el.className ?? '').split(/\s+/).filter(name => name && !name.includes('__') && !name.startsWith('_')).join('.');
    const nodes = [root, ...root.querySelectorAll('*'), ...layers.flatMap(layer => [layer, ...layer.querySelectorAll('*')])]
      .filter(el => el.getClientRects().length).map(el => {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        return { tag: el.tagName, classes: globalClasses(el), text: el.children.length ? '' : el.textContent.trim().slice(0, 48),
          x: rect.x - origin.x, y: rect.y - origin.y, w: rect.width, h: rect.height,
          style: [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.color, style.backgroundColor,
            style.borderTopWidth, style.borderRadius, style.boxShadow, style.opacity, style.transform, style.boxSizing].join('|') };
      });
    return { origin: { x: origin.x, y: origin.y, w: origin.width, h: origin.height }, nodes,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, visual: visualViewport.width };
  }, rootSelector);
}

// Next (Lightning CSS) serializes some Tailwind colors as lab(); Vite keeps oklch(). Compare them as CIELab values.
export function oklchToLab(L, C, H) {
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
  const [l, m, s] = [L + 0.3963377774 * a + 0.2158037573 * b, L - 0.1055613458 * a - 0.0638541728 * b, L - 0.0894841775 * a - 1.2914855480 * b].map(v => v ** 3);
  const X = 1.2268798758459243 * l - 0.5578149944602171 * m + 0.2813910456659647 * s;
  const Y = -0.0405757452148008 * l + 1.1122868032803170 * m - 0.0717110580655164 * s;
  const Z = -0.0763729366746601 * l - 0.4214933324022432 * m + 1.5869240198367816 * s;
  const d50 = [1.0479298208405488 * X + 0.022946793341019088 * Y - 0.05019222954313557 * Z,
    0.029627815688159344 * X + 0.990434484573249 * Y - 0.01707382502938514 * Z,
    -0.009243058152591178 * X + 0.015055144896577895 * Y + 0.7518742899580008 * Z];
  const [fx, fy, fz] = d50.map((v, i) => v / [0.9642956764295677, 1, 0.8251046025104602][i])
    .map(t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
// Next precomputes color-mix() to rgba(); Chrome serializes the same computed color from Vite as color(srgb r g b / a).
const srgb = value => Math.round(Number(value) * 255);
const canonicalColors = style => style
  .replace(/color\(srgb (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)(?: \/ ([\d.]+))?\)/g, (_, r, g, b, alpha) => alpha === undefined
    ? `rgb(${srgb(r)}, ${srgb(g)}, ${srgb(b)})` : `rgba(${srgb(r)}, ${srgb(g)}, ${srgb(b)}, ${alpha})`)
  .replace(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)( \/ [\d.]+)?\)/g, (_, L, C, H, alpha = '') => `lab(${oklchToLab(+L, +C, +H).map(v => v.toFixed(1)).join(' ')}${alpha})`)
  .replace(/lab\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)( \/ [\d.]+)?\)/g, (_, L, a, b, alpha = '') => `lab(${[L, a, b].map(v => (+v).toFixed(1)).join(' ')}${alpha})`);
export function compare(label, web, mobile) {
  const issues = [];
  if (web.nodes.length !== mobile.nodes.length) issues.push(`${label}: node count ${web.nodes.length} vs ${mobile.nodes.length}`);
  let maxGeometry = Math.max(Math.abs(web.origin.x - mobile.origin.x), Math.abs(web.origin.w - mobile.origin.w));
  web.nodes.slice(0, mobile.nodes.length).forEach((original, index) => {
    let node = original; const other = mobile.nodes[index];
    node = { ...node, style: canonicalColors(node.style) }; const peer = { ...other, style: canonicalColors(other.style) };
    for (const key of ['tag', 'classes', 'text', 'style']) if (node[key] !== peer[key]) issues.push(`${label}#${index} ${node.tag}.${node.classes} ${key}: ${node[key]} != ${peer[key]}`);
    maxGeometry = Math.max(maxGeometry, ...['x', 'y', 'w', 'h'].map(key => Math.abs(node[key] - other[key])));
  });
  if (maxGeometry > 0.5) issues.push(`${label}: max geometry difference ${maxGeometry.toFixed(3)}px`);
  return { label, nodes: web.nodes.length, maxGeometry, issues: issues.slice(0, 20), issueCount: issues.length };
}
export async function animationTiming(page, selector) {
  // Presence hooks start keyframes or transitions a frame after the click; poll briefly, then record both kinds.
  return page.evaluate(async sel => {
    for (let frame = 0; frame < 20; frame++) {
      const found = [...document.querySelectorAll(sel)].flatMap(el => el.getAnimations());
      if (found.length) return found.map(animation => ({
        kind: animation.constructor.name, name: animation.animationName || animation.transitionProperty,
        duration: animation.effect.getTiming().duration, easing: animation.effect.getTiming().easing,
        keyframes: animation.effect.getKeyframes().map(frame => `${frame.offset}:${frame.opacity ?? ''}:${frame.transform ?? ''}`).join(',') }))
        .sort((a, b) => `${a.kind}${a.name}`.localeCompare(`${b.kind}${b.name}`));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return [];
  }, selector);
}

/** Finite animations inside the opened layer. CSS-module keyframe names are hashed differently by Next
 * (`file-module__hash__enter`) and Vite (`_enter_hash_1`); both reduce to the authored name (`enter`). */
export async function layerAnimations(page, scope) {
  return page.evaluate(async scope => {
    const describe = el => !el ? '' : `${el.tagName}.${String(el.className?.baseVal ?? el.className ?? '').split(/\s+/)
      .filter(name => name && !name.includes('__') && !name.startsWith('_')).join('.')}`;
    const authored = name => name?.match(/__([A-Za-z0-9-]+)$/)?.[1] ?? name?.match(/^_([A-Za-z0-9-]+)_[a-z0-9]{5}_\d+$/)?.[1] ?? name;
    for (let frame = 0; frame < 20; frame++) {
      const found = document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity
        && animation.effect.target?.closest?.(scope));
      if (found.length) return found.map(animation => ({ target: describe(animation.effect.target), kind: animation.constructor.name,
        name: authored(animation.animationName || animation.transitionProperty), duration: animation.effect.getTiming().duration,
        easing: animation.effect.getTiming().easing,
        // Next's CSS minifier writes translateX(v) as the identical translate(v); compare the transform, not its spelling.
        keyframes: animation.effect.getKeyframes().map(item => `${item.offset}:${item.opacity ?? ''}:${(item.transform ?? '')
          .replace(/translateX\(([^()]+)\)/g, 'translate($1)').replace(/translate\(([^(),]+), 0px\)/g, 'translate($1)')}`).join(',') }))
        .sort((a, b) => `${a.target}${a.kind}${a.name}`.localeCompare(`${b.target}${b.kind}${b.name}`));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return [];
  }, scope);
}

/** Wait until no finite animation runs (entrance fades), e.g. before an evidence screenshot. */
export async function settle(page) {
  await page.evaluate(async () => {
    for (let round = 0; round < 12; round++) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const running = document.getAnimations().filter(animation => animation.playState === 'running'
        && animation.effect?.getTiming().iterations !== Infinity);
      if (!running.length) return;
      await Promise.all(running.map(animation => animation.finished.catch(() => {})));
    }
  });
}
