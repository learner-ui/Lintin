import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNextServer } from "../support/next-server.mjs";

test("full production pages render without read-only gates or Beta notices", async () => {
  const server = createNextServer({
    projectRoot: fileURLToPath(new URL("../../", import.meta.url)),
    port: 4317,
  });
  try {
    await server.start();
    for (const route of ["home", "episodes", "ask", "settings", "upload", "import"]) {
      const response = await server.render(`/dashboard/${route}`);
      assert.equal(response.status, 200, route);
      const html = await response.text();
      assert.doesNotMatch(html, /只读 Beta|Read-only Beta|此功能在只读|查看演示单集/, route);
      assert.doesNotMatch(html, />\s*Beta\s*<|"Beta"/, route);
      // Missing covers are neutral tiles, never a "声" glyph (L-427).
      assert.doesNotMatch(html, />\s*声\s*</, route);
      if (route === "import") {
        assert.match(html, /导入 OPML 文件/);
        assert.doesNotMatch(html, /content-import-beta/);
      }
    }
    // Local personal builds have no accounts: the login route goes home and the shell stays DEMO.
    const login = await server.render("/login");
    assert.equal(login.status, 200);
    const home = await (await server.render("/dashboard/home")).text();
    if (process.env.NEXT_PUBLIC_PNLAB_HOSTED === "1") {
      assert.equal(new URL(login.url).pathname, "/login");
      assert.doesNotMatch(home, /demo@local/);
      assert.match(await login.text(), /使用密码登录/);
    } else {
      assert.equal(new URL(login.url).pathname, "/dashboard/home");
      assert.match(home, /demo@local/);
    }
    assert.doesNotMatch(home, /hosted-session-pending/);
  } finally {
    server.stop();
  }
});
