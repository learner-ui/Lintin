import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { listDescription } from '../../../packages/podcast-domain/src/episode-text.ts';

// Outputs of desktop `truncate_text(plain_text(description), 260)` for the same inputs (Web list rows).
const cases = JSON.parse(readFileSync(new URL('./fixtures/episode-text-desktop.json', import.meta.url), 'utf8')) as Array<{ input: string | null; output: string }>;

test('list descriptions equal the desktop projection Web rows receive', () => {
  for (const { input, output } of cases) assert.equal(listDescription(input), output, JSON.stringify(input)?.slice(0, 60));
});
