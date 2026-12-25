import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

// Verify server rendering itself, not only delayed browser fetches. Separate
// loopback ports and in-memory responses leave the candidate and database alone.
let releaseContent;
const contentGate = new Promise(resolve => { releaseContent = resolve; });
const upstream = createServer(async (request, response) => {
  if (request.url === '/api/public/home') await contentGate;
  response.writeHead(503, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ detail: 'isolated SSR outage' }));
});
upstream.listen(8891, '127.0.0.1');
await once(upstream, 'listening');
const cwd = fileURLToPath(new URL('../../../web/', import.meta.url));
const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3445'], {
  cwd, env: { ...process.env, PNLAB_PREVIEW: '1', NEXT_PUBLIC_PNLAB_HOSTED: '1', PNLAB_API_ORIGIN: 'http://127.0.0.1:8891' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let timedOut = false;
let timeout;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Next fixture did not start')), 15000);
    next.stdout.on('data', chunk => { if (chunk.toString().includes('Ready')) { clearTimeout(timer); resolve(); } });
    next.once('exit', code => { clearTimeout(timer); reject(new Error(`Next fixture exited: ${code}`)); });
  });
  timeout = setTimeout(() => { timedOut = true; releaseContent(); }, 5000);
  const response = await fetch('http://127.0.0.1:3445/dashboard/home', { headers: { Cookie: 'lintin_session=isolated-not-an-identity' } });
  const reader = response.body.getReader();
  let html = '';
  while (!html.includes('<aside class="sidebar"')) {
    const { value, done } = await reader.read();
    if (done) break;
    html += new TextDecoder().decode(value);
  }
  assert.equal(timedOut, false, 'shell must arrive before the delayed public API finishes');
  assert.match(html, /<aside class="sidebar"/);
  assert.match(html, /登录或注册/);
  assert.doesNotMatch(html, /demo@local/);
  releaseContent();
  clearTimeout(timeout);
  await reader.cancel();
  const login = await fetch('http://127.0.0.1:3445/login');
  assert.match(await login.text(), /id="login-email"/);
  console.log('PASS SSR streaming: public shell arrives while content API is pending; login renders with upstream 503');
} finally {
  clearTimeout(timeout);
  releaseContent();
  next.kill('SIGTERM');
  await once(next, 'exit');
  upstream.close();
  upstream.closeAllConnections();
}
