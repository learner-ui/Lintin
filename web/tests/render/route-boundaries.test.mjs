import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createNextServer } from "../support/next-server.mjs";

const projectRoot = new URL("../../", import.meta.url);
const nextServer = createNextServer({ projectRoot, port: 3419 });

before(nextServer.start);
after(nextServer.stop);

test("unknown dashboard routes render the root not-found boundary", async () => {
  const response = await nextServer.render("/dashboard/no-such-route");
  assert.equal(response.status, 404);

  const html = await response.text();
  // Next resolves unmatched URLs to the root boundary: no dashboard shell, but a
  // real page with a working way home instead of its bare default 404.
  assert.match(html, /data-route-error="not-found"/);
  assert.match(html, /页面不存在/);
  assert.match(html, /返回首页/);
  assert.doesNotMatch(html, /404 This page could not be found/);
});

test("unknown root routes render the root not-found boundary", async () => {
  const response = await nextServer.render("/no-such-route");
  assert.equal(response.status, 404);

  const html = await response.text();
  assert.match(html, /data-route-error="not-found"/);
  assert.match(html, /href="\/dashboard\/home"/);
});
