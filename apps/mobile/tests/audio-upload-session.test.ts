import assert from 'node:assert/strict';
import test from 'node:test';
import { createUploadSession, readUploadDraft, type UploadState, type UploadBridge } from '../src/imports/audio-upload-session.ts';

const token = '11111111-1111-4111-8111-111111111111';
const receipt = { cancelled: false, token, name: '节目.mp3', bytes: 100 };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(overrides: Partial<UploadBridge> = {}, requireDevice = () => {}) {
  const states: UploadState[] = []; const discarded: string[] = []; const commits: unknown[] = []; let cleanupFailures = 0;
  const session = createUploadSession({
    prepareAudio: async () => receipt,
    commitAudio: async options => { commits.push(options); return { cancelled: false, episodeID: 7 }; },
    discardAudio: async ({ token }) => { discarded.push(token); }, ...overrides,
  }, requireDevice, state => states.push(state), () => { cleanupFailures++; });
  return { session, states, discarded, commits, last: () => states.at(-1)!, cleanupFailures: () => cleanupFailures };
}

test('picker DTO rejects malformed capabilities and projects no path or content', () => {
  assert.deepEqual(readUploadDraft({ ...receipt, path: '/private/path', content: 'secret' }), { token, name: '节目.mp3', bytes: 100 });
  assert.equal(readUploadDraft({ cancelled: true }), null);
  for (const input of [null, {}, { ...receipt, token: '../escape' }, { ...receipt, name: '/private/source.mp3' },
    { ...receipt, bytes: 0 }, { ...receipt, bytes: 500 * 1024 * 1024 + 1 }, { ...receipt, bytes: 2.5 }]) assert.throws(() => readUploadDraft(input));
});

test('selection creates no episode; explicit save sends four fields once and preserves the receipt for idempotency', async () => {
  const f = fixture();
  await f.session.choose(); assert.equal(f.commits.length, 0); assert.equal(f.last().title, '节目');
  for (const field of ['title', 'description', 'keywords', 'speakers'] as const) f.session.change(field, ` ${field} `);
  await Promise.all([f.session.save(), f.session.save()]);
  assert.deepEqual(f.commits, [{ confirmed: true, token, title: 'title', description: 'description', keywords: 'keywords', speakers: 'speakers' }]);
  assert.equal(f.last().phase, 'complete'); assert.equal(f.last().episodeID, 7);
  await f.session.save(); assert.equal(f.commits.length, 1);
});

test('save failure preserves form, retries only explicitly, and cancelled selection preserves the draft', async () => {
  let fail = true; let cancel = false; const calls: unknown[] = [];
  const f = fixture({ prepareAudio: async () => cancel ? { cancelled: true } : receipt,
    commitAudio: async value => { calls.push(value); if (fail) throw Error('storage failure'); return { cancelled: false, episodeID: 9 }; } });
  await f.session.choose(); f.session.change('description', 'Keep me');
  await f.session.save(); assert.equal(f.last().error, 'storage failure'); assert.equal(f.last().description, 'Keep me');
  assert.equal(f.last().draft?.token, token); assert.equal(calls.length, 1);
  f.session.change('description', 'Must not replace an unknown committed input');
  assert.equal(f.last().description, 'Keep me'); assert.equal(f.last().submitted, true);
  cancel = true; await f.session.choose(); assert.equal(f.last().draft?.token, token);
  fail = false; await f.session.save(); assert.equal(f.last().episodeID, 9); assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  cancel = false; await f.session.choose(); f.session.change('description', 'New selection permits editing');
  assert.equal(f.last().description, 'New selection permits editing'); assert.equal(f.last().submitted, false);
});

test('unmount waits for late picker result then discards without updating a new page', async () => {
  let finish!: (value: unknown) => void;
  const f = fixture({ prepareAudio: () => new Promise(resolve => { finish = resolve; }) });
  const choosing = f.session.choose(); await tick(); const count = f.states.length;
  const cleanup = f.session.dispose(); finish(receipt); await choosing; await cleanup;
  assert.equal(f.states.length, count); assert.deepEqual(f.discarded, [token]); assert.equal(f.commits.length, 0);
});

test('oversized automatic filename stays editable and cannot submit an invalid native request', async () => {
  const f = fixture({ prepareAudio: async () => ({ ...receipt, name: 'x'.repeat(201) + '.mp3' }) });
  await f.session.choose(); await f.session.save();
  assert.equal(f.commits.length, 0); assert.equal(f.last().submitted, false);
  f.session.change('title', 'Short title'); await f.session.save();
  assert.equal(f.commits.length, 1); assert.equal(f.last().episodeID, 7);
});

test('unmount waits for save settlement before cleanup, without cancelling an explicitly submitted save', async () => {
  let finish!: (value: unknown) => void;
  const f = fixture({ commitAudio: () => new Promise(resolve => { finish = resolve; }) });
  await f.session.choose(); const saving = f.session.save(); await tick();
  const count = f.states.length; const cleanup = f.session.dispose(); assert.deepEqual(f.discarded, []);
  finish({ cancelled: false, episodeID: 9 }); await saving; await cleanup;
  assert.equal(f.states.length, count); assert.deepEqual(f.discarded, [token]);
});

test('cleanup failure is audited, explicit remove can retry, and synchronous device failure releases the lock', async () => {
  let fail = true;
  const f = fixture({ discardAudio: async () => { if (fail) throw Error('busy'); } });
  await f.session.choose(); await f.session.remove(); assert.equal(f.last().error, 'busy'); assert.ok(f.last().draft);
  fail = false; await f.session.remove(); assert.equal(f.last().draft, null);
  await f.session.choose(); fail = true; await f.session.dispose(); assert.equal(f.cleanupFailures(), 1);
  const unavailable = fixture({}, () => { throw Error('iOS required'); });
  await unavailable.session.choose(); await unavailable.session.choose();
  assert.equal(unavailable.states.filter(state => state.error === 'iOS required').length, 2);
});

test('navigation cleanup preserves accepted publication while explicit remove cancels it', async () => {
  const calls: unknown[] = [];
  const bridge: Partial<UploadBridge> = {
    commitAudio: async () => { throw Error('publication pending'); },
    discardAudio: async options => { calls.push(options); },
  };
  const leaving = fixture(bridge);
  await leaving.session.choose(); await leaving.session.save(); await leaving.session.dispose();
  assert.deepEqual(calls, [{ token }]);
  const removing = fixture(bridge);
  await removing.session.choose(); await removing.session.save(); await removing.session.remove();
  assert.deepEqual(calls, [{ token }, { token, cancelPendingSave: true }]);
  assert.equal(removing.last().draft, null);
});
