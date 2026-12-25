import assert from 'node:assert/strict';
import test from 'node:test';
import { idlePlayer, latestPlayerState, readPlayerState, requirePlayerCapability } from '../src/player/player-contract.ts';
import { timeLabel } from '../../../packages/podcast-domain/src/time-label.ts';

const sessionId = '11111111-1111-4111-8111-111111111111';
const initial = { ...idlePlayer, sessionId, sequence: 1 };
test('native snapshot normalizes nil but rejects invalid clocks and missing identity', () => {
  assert.deepEqual(readPlayerState({ schemaVersion: 1, sessionId, sequence: 1, status: 'idle', position: 0, rate: 1, volume: 1 }), initial);
  for (const changes of [{ position: NaN }, { rate: 0 }, { status: 'playing' }, { duration: -1 }, { sequence: -1 }, { sequence: 0 }, { sequence: 1.5 }, { sessionId: null }, { sessionId: 'invalid' }, { schemaVersion: 2 }, { schemaVersion: undefined }, { hasNext: 'yes' }, { hasPrevious: 1 }]) {
    assert.throws(() => readPlayerState({ ...initial, ...changes }));
  }
});
test('late replies never replace a newer native event', () => {
  const current = { ...initial, sequence: 3, episodeID: 1, status: 'playing' as const, position: 10 };
  assert.equal(latestPlayerState(current, { ...initial, sequence: 2 }), current);
  assert.equal(latestPlayerState(current, { ...current, sequence: 3, position: 0 }), current);
  assert.equal(latestPlayerState(current, { ...current, sessionId: '22222222-2222-4222-8222-222222222222', sequence: 999 }), current);
  assert.equal(latestPlayerState(current, { ...current, sequence: 4, position: 11 }).position, 11);
});
test('incompatible bridges fail before subscribing or issuing player commands', () => {
  requirePlayerCapability({ schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] });
  for (const value of [null, {}, { schemaVersion: 2, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] }, { schemaVersion: 1, capabilities: [] }]) {
    assert.throws(() => requirePlayerCapability(value));
  }
});
test('shared time labels retain original Web formatting', () => {
  assert.equal(timeLabel(null), '--:--');
  assert.equal(timeLabel(-2), '0:00');
  assert.equal(timeLabel(59.6), '1:00');
  assert.equal(timeLabel(3723), '1:02:03');
});
test('native settings validate the full shared Web range without fabricating missing volume', () => {
  assert.equal(readPlayerState({ ...initial, rate: 3.5, volume: 0 }).rate, 3.5);
  assert.equal(readPlayerState({ ...initial, rate: 0.5, volume: 1 }).volume, 1);
  for (const changes of [{ volume: undefined }, { volume: -0.01 }, { volume: 1.01 }, { volume: NaN }, { volume: '0.5' }, { rate: 3.51 }]) {
    assert.throws(() => readPlayerState({ ...initial, ...changes }));
  }
  assert.throws(() => requirePlayerCapability({ schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1'] }));
});
test('a YouTube selection is external media with a valid video id and an episode identity', () => {
  const playing = { ...initial, episodeID: 7, title: 'Video', status: 'playing', position: 30 };
  assert.equal(readPlayerState({ ...playing, youtubeVideoID: 'dQw4w9WgXcQ' }).youtubeVideoID, 'dQw4w9WgXcQ');
  assert.equal(readPlayerState(playing).youtubeVideoID, null);
  for (const youtubeVideoID of ['short', 'dQw4w9WgXcQ&t=1', 7]) assert.throws(() => readPlayerState({ ...playing, youtubeVideoID }));
  assert.throws(() => readPlayerState({ ...initial, youtubeVideoID: 'dQw4w9WgXcQ' }), 'no video without an episode');
});
