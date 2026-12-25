import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createNextServer } from "../support/next-server.mjs";

test("serves one stable installed-app identity and original-brand PNG icons", async () => {
  const server = createNextServer({ projectRoot: fileURLToPath(new URL("../../", import.meta.url)), port: 4331 });
  try {
    await server.start();
    const response = await server.render("/manifest.webmanifest");
    assert.equal(response.status, 200);
    const manifest = await response.json();
    assert.equal(manifest.id, "/lintin-web-app");
    assert.equal(manifest.start_url, "/dashboard/home");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.name, "聆听");
    for (const icon of [...manifest.icons, { src: "/icons/apple-touch-icon.png", sizes: "180x180" }]) {
      const r = await server.render(icon.src); assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type"), /image\/png/);
      const bytes = Buffer.from(await r.arrayBuffer());
      assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
    }
    for (const path of ["/dashboard/home", "/login?next=%2Fdashboard%2Fepisodes%2F1"]) {
      const html = await (await server.render(path)).text();
      assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
      // Next 16.3 emits the standard capability tag; iOS install mode is also
      // explicitly declared by the standalone web app manifest above.
      assert.match(html, /name="mobile-web-app-capable" content="yes"/);
      assert.match(html, /name="apple-mobile-web-app-title" content="聆听"/);
      assert.match(html, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png"/);
    }
  } finally { server.stop(); }
});
