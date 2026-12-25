import { Capacitor, registerPlugin } from '@capacitor/core';
import { shareDeviceTextFile } from '../library/native-library';

type WebEvent = 'webMounted' | 'webVisible' | 'webHidden' | 'reproductionStarted';
const diagnostics = registerPlugin<{
  record(options: { event: WebEvent }): Promise<void>;
  report(): Promise<{ text: string }>;
}>('LintinPlaybackDiagnostics');

export function recordPlaybackDiagnostic(event: WebEvent) {
  return diagnostics.record({ event });
}

/** Best-effort lifecycle telemetry must never interrupt the UI or provider work. */
export function observePlaybackDiagnostics() {
  if (!Capacitor.isNativePlatform()) return () => {};
  const record = (event: WebEvent) => {
    void recordPlaybackDiagnostic(event).catch(() => console.warn('Playback diagnostic event unavailable.'));
  };
  record('webMounted');
  const visibility = () => record(document.visibilityState === 'visible' ? 'webVisible' : 'webHidden');
  visibility();
  document.addEventListener('visibilitychange', visibility);
  return () => document.removeEventListener('visibilitychange', visibility);
}

export async function exportPlaybackDiagnostics() {
  const report = await diagnostics.report();
  if (typeof report.text !== 'string' || report.text.length > 256 * 1024) throw new Error('Invalid playback diagnostic report');
  await shareDeviceTextFile(report.text, 'Lintin-playback-diagnostics.txt');
}
