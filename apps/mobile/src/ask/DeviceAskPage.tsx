import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { AskWelcomeSurface } from '../../../../web/app/dashboard/ask/ask-welcome-surface';
import { ActionNotice } from '../../../../web/components/ActionNotice';
import { currentModel, nativeKnowledge } from '../knowledge/native-knowledge';
import { nativeLibraryAsk, libraryAskSessions } from './native-library-ask';
import { DeviceAskQuery } from './DeviceAskQuery';

export type DeviceAskPorts = {
  client?: typeof nativeLibraryAsk; sessions?: typeof libraryAskSessions; models?: typeof nativeKnowledge.models;
  play: (episodeID: number, seconds: number) => Promise<unknown>;
};
export function DeviceAskPage({ mode, question: initialQuestion = '', id, client = nativeLibraryAsk,
  sessions = libraryAskSessions, models = nativeKnowledge.models, play }: DeviceAskPorts & {
  mode: 'welcome' | 'query' | 'saved'; question?: string; id?: string;
}) {
  const navigate = useNavigate();
  const [question, setQuestion] = useState(initialQuestion);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const [attempt, setAttempt] = useState(0);
  const preparing = useRef<AbortController | null>(null);
  useEffect(() => () => preparing.current?.abort(), []);
  const notify = (message: string) => setNotice(previous => ({ message, sequence: previous.sequence + 1 }));
  function stopPreparing() {
    preparing.current?.abort(); preparing.current = null; setLoading(false);
  }
  async function prepare(value: string) {
    if (preparing.current) return;
    const next = value.trim();
    if ([...next].length < 2 || [...next].length > 500) { notify('请输入 2–500 个字符的问题。'); return; }
    const controller = new AbortController(); preparing.current = controller; setLoading(true);
    try {
      // As on Web, submitting asks the current model service directly.
      const { capabilityID } = await currentModel(controller.signal, models);
      sessions.startAskQuery(next, capabilityID);
      stopPreparing();
      setAttempt(value => value + 1);
      navigate('/dashboard/ask/q?q=' + encodeURIComponent(next));
    } catch (error) {
      if (!controller.signal.aborted) {
        preparing.current = null; setLoading(false);
        notify(error instanceof Error ? error.message : '无法读取本机模型。');
      }
    }
  }
  return <>
    {mode === 'welcome' ? <AskWelcomeSurface question={question} loading={loading} onChange={setQuestion}
      onSubmit={event => { event?.preventDefault(); void prepare(question); }} onStop={stopPreparing}
      onAsk={value => { setQuestion(value); void prepare(value); }} />
      : <DeviceAskQuery key={attempt} question={initialQuestion} id={id} client={client} sessions={sessions}
        play={play} onAsk={value => void prepare(value)} />}
    <ActionNotice message={notice.message} sequence={notice.sequence} />
  </>;
}
