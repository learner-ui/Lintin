import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = new URL('../build/production-bundle-boundary.json', import.meta.url);
await build({ root, logLevel: 'error', build: { write: false }, plugins: [{
  name: 'lintin-production-boundary-evidence',
  generateBundle() {
    const modules = [...this.getModuleIds()].filter(id => !id.startsWith('\0'));
    const forbidden = modules.filter(id => /\/node_modules\/next\/|\/web\/lib\/api(?:[./-])|\/web\/components\/PlayerProvider\.|\/tests\/fixtures\//.test(id));
    const react = modules.filter(id => /\/node_modules\/react\/index\.js$/.test(id));
    const reactDOM = modules.filter(id => /\/node_modules\/react-dom\/index\.js$/.test(id));
    mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
    writeFileSync(output, JSON.stringify({ modules: modules.length, forbidden, react, reactDOM }, null, 2));
    assert.deepEqual(forbidden, [], 'production must not import Next, Web HTTP API, Web player runtime or fixtures');
    assert.equal(react.length, 1, 'one React instance');
    assert.equal(reactDOM.length, 1, 'one ReactDOM instance');
  },
}] });
console.log(fileURLToPath(output));
