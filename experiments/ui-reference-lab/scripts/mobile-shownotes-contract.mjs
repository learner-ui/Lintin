import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const root = new URL('../../../', import.meta.url);
const require = createRequire(new URL('apps/mobile/package.json', root));
const ts = require('typescript');
const source = readFileSync(new URL('apps/mobile/src/episodes/shownotes-html.ts', root), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const corpus = JSON.parse(readFileSync(new URL('apps/mobile/tests/fixtures/shownotes-contract.json', root)));
assert.equal(createHash('sha256').update(readFileSync(new URL(corpus.source, root))).digest('hex'), corpus.sha256, 'refresh corpus when Python rules change');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
const requests = [];
await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
try {
  await page.setContent('<main></main>');
  const result = await page.evaluate(({ compiled, cases }) => {
    const exports = {};
    new Function('exports', compiled)(exports);
    const normalize = value => { const t = document.createElement('template'); t.innerHTML = value; return t.innerHTML; };
    return cases.map(item => ({ name: item.name, actual: normalize(exports.shownotesHTML(item.source, document)), expected: normalize(item.expected) }));
  }, { compiled, cases: corpus.cases });
  for (const item of result) assert.equal(item.actual, item.expected, item.name);
  const hostile = await page.evaluate(compiled => {
    const exports = {}; new Function('exports', compiled)(exports);
    const values = [
      '<img src="https://cdn.invalid/test.png" onerror="window.bad=1"><script>window.bad=1</script>',
      '<a href="capacitor://localhost/_capacitor_file_/secret">local</a><a href="https://user:password@evil.invalid">credentials</a>',
      '<svg><foreignObject><img src=x onerror="window.bad=1"></foreignObject></svg>',
      '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=x onerror=window.bad=1>">',
      '<template><img src="https://evil.invalid/a"></template><form action="javascript:bad()"><input autofocus onfocus="bad()"></form>',
      '<a href="java&#x09;script:alert(1)">bad</a><img src="data:image/svg+xml,evil">',
      '<a href="//evil.invalid">relative</a><a href="file:///secret">file</a><a href="tel:123">tel</a>',
    ];
    return values.map(source => exports.shownotesHTML(source, document));
  }, compiled);
  for (const html of hostile) assert.doesNotMatch(html, /<(?:script|iframe|svg|math|template|form|input)|\bon\w+=|javascript:|capacitor:|file:|data:|user:password/);
  assert.deepEqual(requests, [], 'sanitization itself must not fetch publisher resources');
  console.log(`PASS ${result.length} Python presentation fixtures and ${hostile.length} hostile HTML cases; zero parse-time network requests`);
} finally { await browser.close(); }
