import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error Node's type-stripping runner requires an explicit extension.
import { prepareOfflineCopy, readOfflineEpisode, type OfflineDraft } from '../features/offline/offline-contract.ts';

const draft: OfflineDraft = {
  episode: { id: 1, podcast_id: 2, title: 'Episode', podcast_title: 'Podcast', published_at: '' },
  text: { knowledge: null, sentences: [{ id: 0, text: 'Source', start_seconds: 0, end_seconds: 5, source: 'transcript_raw', kind: 'sentence' }] },
  canDownloadAudio: true,
  translations: [{ language_code: 'en', language_label: 'English', short_code: 'EN', status: 'SUCCEEDED', output: {
    language_code: 'en', language_label: 'English', summary: 'Summary', takeaways: [], outline: [], mindmap: {},
    keywords: [], highlights: [], qa: [], transcript: [{ sentence_id: '0', text: 'Translation' }],
  } }],
};
test('rejects empty selection and translation without saved/selected text', () => {
  assert.throws(() => prepareOfflineCopy(draft, { text: false, audio: false, languages: [] }, null));
  assert.throws(() => prepareOfflineCopy(draft, { text: false, audio: false, languages: ['en'] }, null));
});
test('copies selected text and translation without changing the source or claiming audio', () => {
  const copy = prepareOfflineCopy(draft, { text: true, audio: false, languages: ['en'] }, null);
  assert.equal(copy.audio, false); assert.equal(copy.translations.length, 1);
  copy.text!.sentences[0].text = 'Copy changed';
  assert.equal(draft.text!.sentences[0].text, 'Source');
  assert.equal(readOfflineEpisode(copy), copy);
});
test('new audio intent preserves existing text/translation and waits for actual file publication', () => {
  const copy = prepareOfflineCopy(draft, { text: true, audio: false, languages: ['en'] }, null);
  const next = prepareOfflineCopy(draft, { text: false, audio: true, languages: [] }, copy);
  assert.deepEqual(next.text, copy.text); assert.deepEqual(next.translations, copy.translations);
  assert.equal(next.audio, false);
});
test('rejects unavailable text/audio/language rather than marking them downloaded', () => {
  assert.throws(() => prepareOfflineCopy({ ...draft, text: null }, { text: true, audio: false, languages: [] }, null));
  assert.throws(() => prepareOfflineCopy({ ...draft, canDownloadAudio: false }, { text: false, audio: true, languages: [] }, null));
  assert.throws(() => prepareOfflineCopy(draft, { text: true, audio: false, languages: ['ja'] }, null));
});
test('refreshing source discards old translation copies that refer to the old source', () => {
  const copy = prepareOfflineCopy(draft, { text: true, audio: false, languages: ['en'] }, null);
  const changed = structuredClone(draft); changed.text!.sentences[0].text = 'New source';
  const next = prepareOfflineCopy(changed, { text: true, audio: false, languages: [] }, copy);
  assert.equal(next.translations.length, 0); assert.equal(copy.translations.length, 1);
});
