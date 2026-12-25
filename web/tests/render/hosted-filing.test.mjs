import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNextServer } from "../support/next-server.mjs";

test("the hosted public login shows the registered ICP link without changing local mode", async () => {
  const server = createNextServer({ projectRoot: fileURLToPath(new URL("../../", import.meta.url)), port: 4328 });
  try {
    await server.start();
    const response = await server.render("/login");
    assert.equal(response.status, 200);
    const html = await response.text();
    if (process.env.NEXT_PUBLIC_PNLAB_HOSTED === "1") {
      assert.equal(new URL(response.url).pathname, "/login");
      const registration = process.env.NEXT_PUBLIC_PNLAB_ICP?.trim();
      const filing = html.match(/href="https:\/\/beian\.miit\.gov\.cn\/"[^>]*>([^<]*)<\/a>/);
      if (registration) assert.equal(filing?.[1], registration);
      else assert.equal(filing, null);
      assert.match(html, /使用邮箱继续/);
      assert.match(html, /使用密码登录/);
      const password = await server.render("/login?mode=password");
      const form = await password.text();
      assert.match(form, /type="password"/);
      assert.match(form, /创建账号/);
    } else {
      assert.equal(new URL(response.url).pathname, "/dashboard/home");
      assert.doesNotMatch(html, /href="https:\/\/beian\.miit\.gov\.cn\/"/);
    }
  } finally { server.stop(); }
});
