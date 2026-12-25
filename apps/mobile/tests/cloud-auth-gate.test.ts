import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  activeCloudScope,
  cloudApi,
  cloudExportEpisode,
  cloudShareItem,
  cloudUploadAudio,
  requireActiveCloudScope,
  setActiveCloudScope,
  signedOutMode,
} from '../src/cloud/cloud-client.ts';

test('signedOutMode enforces unauthenticated auth state and clears active cloud scope', () => {
  assert.equal(signedOutMode.mode, 'unauthenticated');
  assert.equal(signedOutMode.authenticated, false);
  assert.equal(signedOutMode.scope, 'unauthenticated');

  setActiveCloudScope(null);
  assert.equal(activeCloudScope(), null);
  assert.throws(() => requireActiveCloudScope(), /请先登录云端账号/);

  setActiveCloudScope('00000000-0000-0000-0000-000000000001');
  assert.equal(activeCloudScope(), '00000000-0000-0000-0000-000000000001');
  assert.equal(requireActiveCloudScope(), '00000000-0000-0000-0000-000000000001');
  setActiveCloudScope(null);
});

test('cloud API wrappers require native device and active scope', async () => {
  setActiveCloudScope(null);
  await assert.rejects(() => cloudApi('/api/episodes'), /请在 iOS App 中登录云端账号|请先登录云端账号/);
  await assert.rejects(
    () => cloudUploadAudio({ token: 'tok', title: 'Test', description: '', keywords: '', speakers: '' }),
    /请在 iOS App 中登录云端账号/,
  );
  await assert.rejects(() => cloudExportEpisode(1, 'markdown'), /请在 iOS App 中登录云端账号/);
  await assert.rejects(() => cloudShareItem('hello'), /请在 iOS App 中登录云端账号/);
});

test('unauthenticated shell & router lock away all dashboard routes and local downloads', () => {
  const routesSource = readFileSync(resolve(import.meta.dirname, '../src/navigation/MobileRoutes.tsx'), 'utf8');
  assert.match(routesSource, /if \(!state\.authenticated\)[\s\S]*<Route path="\/login" element=\{<CloudLogin \/>\} \/>[\s\S]*<Route path="\*" element=\{<Navigate to="\/login" replace \/>\} \/>/);
  assert.doesNotMatch(routesSource, /downloads\/:episodeID/);
  assert.doesNotMatch(routesSource, /view=downloads/);
  assert.match(routesSource, /\/dashboard\/public-corpus/);
  assert.match(routesSource, /\/dashboard\/jobs/);

  const settingsSource = readFileSync(resolve(import.meta.dirname, '../src/settings/DeviceSettings.tsx'), 'utf8');
  assert.match(settingsSource, /state\.user\.role === 'admin'/);
  assert.match(settingsSource, /<DeviceDeveloperSettings \/>/);
  assert.match(settingsSource, /<DeviceMemberSettings \/>/);

  const scopedPlaybackSource = readFileSync(resolve(import.meta.dirname, '../src/player/scoped-playback-library.ts'), 'utf8');
  assert.match(scopedPlaybackSource, /clipReview:.*library\.clipReview\(\{ \.\.\.options, \.\.\.scope \}\)/);
  assert.match(scopedPlaybackSource, /externalMedia:.*library\.externalMedia\(\{ \.\.\.options, \.\.\.scope \}\)/);

  const listDetailSource = readFileSync(resolve(import.meta.dirname, '../src/lists/DeviceListDetail.tsx'), 'utf8');
  assert.doesNotMatch(listDetailSource, /library\.queueCommand/);

  const nativeLibrarySource = readFileSync(resolve(import.meta.dirname, '../src/library/native-library.ts'), 'utf8');
  assert.doesNotMatch(nativeLibrarySource, /scope=catalog&(?:state|sort)=/);
  assert.match(nativeLibrarySource, /scope=catalog&podcast_id=\$\{podcastID\}/);
  assert.doesNotMatch(nativeLibrarySource, /discovery\/podcasts\?limit=100|public-corpus\/feeds|scope=catalog&podcast_id=\$\{pid\}/);

  const mainSource = readFileSync(resolve(import.meta.dirname, '../src/main.tsx'), 'utf8');
  assert.match(mainSource, /if \(!state\.authenticated\) return <MobileRoutes \/>;/);
  assert.match(mainSource, /clearCloudEpisodeDetailCache\(\)/);
  assert.match(mainSource, /<MobilePlaybackProvider key=\{state\.scope\}>/);
  assert.doesNotMatch(mainSource, /processingPipeline/);
});

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkSourceFiles(full));
    else if (/\.(ts|tsx|css)$/.test(entry)) out.push(full);
  }
  return out;
}

test('no retired local-first Capacitor plugin or obsolete download references remain in src', () => {
  const retired = /\b(LintinDiscovery|LintinASR|LintinKnowledge|LintinProcessing|LintinEpisodeChat|LintinLibraryAsk|LintinSavedLists|LintinClips|LintinAudioImport|LintinProviders|LintinProcessingDiagnostics)\b/;
  const srcRoot = resolve(import.meta.dirname, '../src');
  for (const file of walkSourceFiles(srcRoot)) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, retired, `Unexpected retired plugin reference in ${file}`);
  }
});
