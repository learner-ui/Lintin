import test from 'node:test';
import assert from 'node:assert/strict';
import { createEpisodeChatKeyboardScope } from '../src/chat/episode-chat-keyboard-scope.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('chat waits for overlay mode and restores Native exactly once', async () => {
  const modes: string[] = [];
  const acquire = createEpisodeChatKeyboardScope({ async setResizeMode({ mode }) { modes.push(mode); } });
  const scope = acquire(); await scope.ready;
  assert.deepEqual(modes, ['none']);
  scope.release(); scope.release(); await settle();
  assert.deepEqual(modes, ['none', 'native']);
});

test('close and reopen while acquisition is delayed preserves the latest mode', async () => {
  const modes: string[] = [];
  let releaseFirst!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const acquire = createEpisodeChatKeyboardScope({ async setResizeMode({ mode }) {
    modes.push(mode); if (modes.length === 1) await first;
  } });
  const old = acquire(); old.release(); const current = acquire(); await settle();
  assert.deepEqual(modes, ['none']);
  releaseFirst(); await current.ready;
  assert.deepEqual(modes, ['none', 'native', 'none']);
  current.release(); await settle();
  assert.equal(modes.at(-1), 'native');
});

test('a rejected plugin operation is reported without blocking focus or restoration', async () => {
  let attempts = 0, warnings = 0;
  const modes: string[] = [];
  const acquire = createEpisodeChatKeyboardScope({ async setResizeMode({ mode }) {
    modes.push(mode); if (++attempts === 1) throw new Error('unavailable');
  } }, () => { warnings++; });
  const scope = acquire(); await scope.ready;
  scope.release(); await settle();
  assert.equal(warnings, 1);
  assert.deepEqual(modes, ['none', 'native']);
});
