import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AskQuerySurface } from '../../../../web/app/dashboard/ask/ask-query-surface';
import { AskAnswerDocument } from '../../../../web/app/dashboard/ask/ask-answer-document';
import { AskSourceDialog } from '../../../../web/app/dashboard/ask/ask-source-dialog';
import { ActionNotice } from '../../../../web/components/ActionNotice';
import type { AskAnswer, Citation } from '../../../../web/app/dashboard/ask/ask-types';
import { nativeLibraryAsk, libraryAskSessions } from './native-library-ask';
import type { DeviceAskPorts } from './DeviceAskPage';

export function DeviceAskQuery({ question, id, client = nativeLibraryAsk, sessions = libraryAskSessions, play, onAsk }: DeviceAskPorts & {
  question: string; id?: string; onAsk: (question: string) => void;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<{ answer: AskAnswer | null; loading: boolean; error: string }>({ answer: null, loading: true, error: '' });
  useEffect(() => {
    const controller = new AbortController();
    const pending = id ? null : sessions.getAskQuerySession(question);
    const detach = pending?.attach();
    const request = pending ? pending.promise : client.saved(id ? { id } : { question }, controller.signal);
    void request.then(answer => {
      if (!controller.signal.aborted) setState({ answer, loading: false, error: answer ? '' : '没有找到已保存的回答。' });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ answer: null, loading: false, error: error instanceof Error ? error.message : '问答未完成。' });
    });
    return () => { controller.abort(); detach?.(); };
  }, [client, sessions, question, id]);
  return <AskQuerySurface question={state.answer?.question ?? question} loading={state.loading} error={state.error}
    onStop={() => { sessions.cancelAskQuery(question); navigate('/dashboard/ask?question=' + encodeURIComponent(question)); }}
    onRetry={() => question ? onAsk(question) : navigate('/dashboard/ask')}>
    {state.answer && <DeviceAskResult answer={state.answer} play={play} client={client} onAsk={onAsk} />}
  </AskQuerySurface>;
}

function DeviceAskResult({ answer, play, client, onAsk }: Required<Pick<DeviceAskPorts, 'client' | 'play'>> & { answer: AskAnswer; onAsk: (question: string) => void }) {
  const [source, setSource] = useState<Citation | null>(null);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const closeSource = useCallback(() => setSource(null), []);
  function notify(message: string) { setNotice(previous => ({ message, sequence: previous.sequence + 1 })); }
  async function playSource(value: Citation) {
    try { await play(value.episode_id, value.start_seconds); closeSource(); }
    catch (error) { notify(error instanceof Error ? error.message : '无法播放来源音频。'); }
  }
  async function share() {
    if (!answer.ai?.run_id) { notify('这条回答尚未保存，暂时无法分享。'); return; }
    try { await client.share(answer.ai.run_id); }
    catch (error) { notify(error instanceof Error ? error.message : '无法打开系统分享。'); }
  }
  return <>
    <AskAnswerDocument question={answer.question} answer={answer.answer} citations={answer.citations}
      onOpenSource={setSource} onShare={() => void share()} onAskRelated={onAsk} />
    {source && <AskSourceDialog source={source} onClose={closeSource} onPlay={value => void playSource(value)} />}
    <ActionNotice message={notice.message} sequence={notice.sequence} />
  </>;
}
