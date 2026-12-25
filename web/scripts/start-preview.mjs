import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// This launcher never kills an existing listener or deletes build/user data.
const root = fileURLToPath(new URL("../", import.meta.url));
const port = 3000;
const next = join(root, "node_modules/next/dist/bin/next");
const env = {
  ...process.env,
  PNLAB_PREVIEW: "1",
  // Main preview uses the retained API. Explicit overrides remain available
  // for isolated fixtures and diagnostics.
  PNLAB_API_ORIGIN: process.env.PNLAB_API_ORIGIN ?? "http://127.0.0.1:8877",
};
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once("error", () => reject(new Error(`Port ${port} is occupied. Inspect and stop only the intended preview before rebuilding.`)));
  probe.listen(port, "127.0.0.1", () => probe.close(resolve));
});

const build = spawnSync(process.execPath, [next, "build"], { cwd: root, env, stdio: "inherit" });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

const runtime = join(root, ".preview-runtime");
mkdirSync(runtime, { recursive: true });
const log = join(runtime, `preview-${Date.now()}.log`);
const fd = openSync(log, "a", 0o600);
const server = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: root, env, detached: true, stdio: ["ignore", fd, fd],
});
closeSync(fd);
let spawnError;
server.on("error", (error) => { spawnError = error; });
server.unref();
writeFileSync(join(runtime, "server.json"), JSON.stringify({ pid: server.pid, port, root, log, startedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });

for (let attempt = 0; attempt < 30; attempt += 1) {
  if (spawnError) throw spawnError;
  if (server.exitCode !== null) throw new Error(`Preview exited; inspect ${log}`);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/dashboard/new`, { signal: AbortSignal.timeout(2000) });
    if (response.ok) {
      console.log(`Preview ready: http://127.0.0.1:${port}/dashboard/new\nPID: ${server.pid}\nLog: ${log}`);
      process.exit(0);
    }
  } catch { /* Startup is bounded; failures remain in the dedicated log. */ }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
throw new Error(`Preview did not become ready; inspect PID ${server.pid} and ${log}. No automatic restart was attempted.`);
