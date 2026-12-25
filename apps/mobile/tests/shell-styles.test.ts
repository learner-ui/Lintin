import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('mobile consumes Web root styles in the exact same cascade order', () => {
  const web = readFileSync(new URL('../../../web/app/layout.tsx', import.meta.url), 'utf8');
  const mobile = readFileSync(new URL('../src/navigation/web-shell-styles.ts', import.meta.url), 'utf8');
  const imports = (source: string) => [...source.matchAll(/import ["']([^"']+)["'];/g)]
    .map(match => match[1].replace(/^.*\/web\/app\//, './'));
  assert.deepEqual(imports(mobile), imports(web));
});
