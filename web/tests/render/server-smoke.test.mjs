import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createNextServer } from "../support/next-server.mjs";

const projectRoot = new URL("../../", import.meta.url);
const nextServer = createNextServer({ projectRoot, port: 3417 });

before(nextServer.start);
after(nextServer.stop);

const render = (pathname) => nextServer.render(pathname);

test("server-renders the product home route", async () => {
  const response = await render("/dashboard/home");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>聆听 · 本地播客知识库<\/title>/i);
  // Server HTML has no API data: show truthful pending UI, never false empty rails.
  assert.match(html, /data-home-skeleton="collections"/);
  assert.match(html, /data-home-skeleton="podcasts"/);
  assert.match(html, /data-home-skeleton="episodes"/);
  assert.match(html, /role="status" aria-label="加载中…"/);
  assert.doesNotMatch(html, /podwise-home-empty-row/);
  assert.match(html, />上传</);
  assert.doesNotMatch(html, /从声音到可检索知识|听得更少，理解更多。|本机忠实转录/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|Building your site/);
});
