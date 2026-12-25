import { spawn } from "node:child_process";

export function createNextServer({ projectRoot, port }) {
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;

  async function start() {
    server = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      { cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"], env: process.env },
    );

    const output = [];
    server.stdout.on("data", (chunk) => output.push(chunk.toString()));
    server.stderr.on("data", (chunk) => output.push(chunk.toString()));
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (server.exitCode !== null) {
        throw new Error(`Next.js test server exited early:\n${output.join("")}`);
      }
      try {
        const response = await fetch(`${baseUrl}/dashboard/home`);
        if (response.ok) return;
      } catch {
        // The server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out starting Next.js test server:\n${output.join("")}`);
  }

  function stop() {
    server?.kill("SIGTERM");
  }

  function render(pathname) {
    return fetch(`${baseUrl}${pathname}`, {
      headers: { accept: "text/html" },
    });
  }

  return { render, start, stop };
}
