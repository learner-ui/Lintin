import { PlayerSettingsDialog, type PlayerSettingsPresence } from '../../../../web/components/PlayerSettingsDialog';
import type { useNativePlayer } from './use-native-player';

/** Shared Web settings surface; displayed values always come from the native snapshot. */
export function NativePlayerSettings({ playback, presence, text, onClose }: {
  playback: ReturnType<typeof useNativePlayer>;
  presence: PlayerSettingsPresence;
  text: (zh: string, en: string) => string;
  onClose: () => void;
}) {
  return <PlayerSettingsDialog presence={presence} text={text} onClose={onClose}
    error={playback.error}
    rate={playback.state.rate} volume={playback.state.volume}
    onRateChange={rate => { void playback.command('rate', rate); }}
    onVolumeChange={volume => { void playback.command('volume', volume); }} />;
}
