import { useEffect } from 'react';
import { observePlaybackDiagnostics } from './playback-diagnostics';

export function PlaybackDiagnosticLifecycle() {
  useEffect(observePlaybackDiagnostics, []);
  return null;
}
