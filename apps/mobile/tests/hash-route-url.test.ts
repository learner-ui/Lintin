import assert from 'node:assert/strict';
import test from 'node:test';
import { hashRouteURL } from '../src/navigation/hash-route-url.ts';

test('hash navigation preserves route query independently from bundled resource URL', () => {
  for (const base of ['capacitor://localhost', 'http://127.0.0.1:5174']) {
    const input = new URL(`${base}/index.html?resource=1#/dashboard/episodes/42?tab=transcript`);
    const result = hashRouteURL(input);
    assert.equal(result.pathname, '/dashboard/episodes/42');
    assert.equal(result.search, '?tab=transcript');
    assert.equal(input.pathname, '/index.html');
    assert.equal(input.search, '?resource=1');
    assert.equal(hashRouteURL(new URL(base)).pathname, '/');
  }
});
