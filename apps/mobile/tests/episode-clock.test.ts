import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { useDeviceEpisodeClock } from '../src/episodes/use-device-episode-clock.ts';
import { idlePlayer } from '../src/player/player-contract.ts';

function readClock(query: string, savedPosition?: number, currentEpisodeID: number | null = null) {
  function Probe() {
    const clock = useDeviceEpisodeClock(1, savedPosition, { ...idlePlayer, episodeID: currentEpisodeID, position: 71 });
    return createElement('output', null, clock.activeTime);
  }
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/dashboard/episodes/1${query}`] }, createElement(Probe)));
}

test('display clock prefers finite nonnegative deep-link time over saved position without a media port', () => {
  assert.equal(readClock('?t=42.5', 19), '<output>42.5</output>');
  assert.equal(readClock('?t=0', 19), '<output>0</output>');
  for (const query of ['', '?t=-1', '?t=Infinity', '?t=NaN', '?t=invalid']) {
    assert.equal(readClock(query, 19), '<output>19</output>');
  }
  assert.equal(readClock(''), '<output>0</output>');
});

test('only the current episode uses the Native playback clock; another episode keeps its own cursor', () => {
  assert.equal(readClock('?t=42', 19, 1), '<output>71</output>');
  assert.equal(readClock('?t=42', 19, 2), '<output>42</output>');
  assert.equal(readClock('', 19, 2), '<output>19</output>');
});
