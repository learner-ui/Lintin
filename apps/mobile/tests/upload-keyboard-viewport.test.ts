import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadFocusScrollDelta } from '../src/imports/upload-keyboard-viewport.ts';

test('upload keyboard scroll exposes the obscured next field without moving the active field above the safe area', () => {
  assert.equal(uploadFocusScrollDelta(186, 284, 410, 76, 349), 61);
  assert.equal(uploadFocusScrollDelta(100, 198, 420, 76, 300), 24);
  assert.equal(uploadFocusScrollDelta(100, 140, 240, 76, 349), 0);
  assert.equal(uploadFocusScrollDelta(40, 80, 180, 76, 349), -36);
  // Installed WKWebView: keyboard height 470, nav top 324, safe inset 62.
  // Rects already have the visible origin despite reported offsetTop=404.
  assert.equal(uploadFocusScrollDelta(215, 255, 391, 74, 312), 79);
  assert.equal(uploadFocusScrollDelta(136, 234, 350, 122, 312), 14);
  assert.equal(uploadFocusScrollDelta(74, 114, 250, 122, 312), -48);
});

test('invalid or occluded viewport is not a scroll command', () => {
  assert.equal(uploadFocusScrollDelta(100, 140, 240, 300, 100), 0);
  assert.equal(uploadFocusScrollDelta(100, 140, Number.NaN, 76, 349), 0);
});
