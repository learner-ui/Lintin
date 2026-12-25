import assert from 'node:assert/strict';
import test from 'node:test';
import { mobileShellHref, shellPathname, shouldNavigateInApp } from '../src/navigation/shell-navigation.ts';

test('dashboard navigation preserves query and anchor while external URLs stay external', () => {
  assert.equal(mobileShellHref('/dashboard/episodes/12?tab=transcript&t=15#segment-3'), '#/dashboard/episodes/12?tab=transcript&t=15#segment-3');
  for (const url of ['https://example.com', '//example.com/dashboard', 'mailto:help@example.com', '/dashboard-other']) {
    assert.equal(mobileShellHref(url), url);
  }
});

test('canonical and existing deep links produce the correct shell state', () => {
  assert.equal(shellPathname(''), '/dashboard/episodes');
  assert.equal(shellPathname('#settings/providers'), '/dashboard/settings');
  assert.equal(shellPathname('#episodes/12/transcript'), '/dashboard/episodes/12');
  assert.equal(shellPathname('#/dashboard/settings?section=general'), '/dashboard/settings');
  assert.equal(shellPathname('#/dashboard/episodes/12?tab=transcript#s2'), '/dashboard/episodes/12');
  for (const hash of ['#unknown', '#https://example.com', '#/dashboard-other']) assert.equal(shellPathname(hash), '/not-found');
});

test('modified clicks, cancellation, download and external targets keep browser semantics', () => {
  const click = { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  assert.equal(shouldNavigateInApp(click, '/dashboard/home'), true);
  for (const key of ['defaultPrevented', 'metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
    assert.equal(shouldNavigateInApp({ ...click, [key]: true }, '/dashboard/home'), false);
  }
  assert.equal(shouldNavigateInApp({ ...click, button: 1 }, '/dashboard/home'), false);
  assert.equal(shouldNavigateInApp(click, '/dashboard/home', '_blank'), false);
  assert.equal(shouldNavigateInApp(click, '/dashboard/home', undefined, ''), false);
  assert.equal(shouldNavigateInApp(click, 'https://example.com'), false);
});
