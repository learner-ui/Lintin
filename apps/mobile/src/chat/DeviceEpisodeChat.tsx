import { useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard, KeyboardResize } from '@capacitor/keyboard';
import { EpisodeChat } from '../../../../web/app/dashboard/episodes/[id]/episode-chat';
import type { EpisodeChatPorts } from '../../../../web/app/dashboard/episodes/[id]/use-episode-chat';
import { nativeEpisodeChatHistory } from './native-episode-chat-history';
import { nativeEpisodeAnswer } from './native-episode-answer';
import { currentModel, nativeKnowledge } from '../knowledge/native-knowledge';
import { createEpisodeChatKeyboardScope } from './episode-chat-keyboard-scope';
import '../../../../web/app/episode-chat.css';

type Props = {
  episodeID: number; title: string; onLocate: (seconds: number) => void;
  history?: EpisodeChatPorts['history']; answer?: typeof nativeEpisodeAnswer; models?: typeof nativeKnowledge.models;
};

const acquireKeyboard = createEpisodeChatKeyboardScope({ setResizeMode: ({ mode }) =>
  Keyboard.setResizeMode({ mode: mode === 'none' ? KeyboardResize.None : KeyboardResize.Native }) });

/** Web Episode Chat over the device: answers use the current model service directly, as on Web. */
export function DeviceEpisodeChat({ episodeID, title, onLocate, history = nativeEpisodeChatHistory,
  answer = nativeEpisodeAnswer, models = nativeKnowledge.models }: Props) {
  const ports = useMemo<EpisodeChatPorts>(() => ({ history, stream: async (request, signal, progress) => {
    const { capabilityID } = await currentModel(signal, models);
    return answer(request, capabilityID, signal, progress);
  } }), [history, answer, models]);
  return <EpisodeChat episodeId={episodeID} episodeTitle={title} providerId={null} onLocate={onLocate} ports={ports}
    acquireKeyboard={Capacitor.isNativePlatform() ? acquireKeyboard : undefined} />;
}
