import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { EpisodeChat } from '../../../../web/app/dashboard/episodes/[id]/episode-chat';
import { streamEpisodeAnswer } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-api';
import { createWebEpisodeChatHistory } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-history';
import { DeviceEpisodeChat } from '../../src/chat/DeviceEpisodeChat';
import { createEpisodeChatHistoryClient } from '../../src/chat/episode-chat-history-client';
import { createEpisodeAnswerClient } from '../../src/chat/episode-answer-client';
import '../../src/navigation/web-shell-styles';

const f = window.episodeChatFixture = { revision: 0, messages: [], calls: [], locates: [], listener: null, finish: null, cancel: null };
const acquireKeyboard = new URLSearchParams(location.search).has('delayedKeyboard') ? () => ({
  ready: new Promise(resolve => { f.keyboardReady = resolve; }),
  release() { f.calls.push('keyboard-release'); },
}) : undefined;
const citation = { episode_id: 7, episode_title: '隔离聊天测试单集', podcast_title: 'Fixture', start_seconds: 12, text: '这是唯一的本集来源。', source_layer: 'raw' };
const finalText = '本集解释了**合成测试内容**[1]。\n\n---\n\n你可能还想问：\nA. 这一结论有什么条件？\nB. 具体有哪些例子？';
const result = question => ({ question, answer: finalText, mode: 'ai-grounded-retrieval', citations: [citation] });
const bridge = {
  async history({ episodeID }) { f.calls.push('history'); return { episodeID, revision: f.revision, messagesJSON: JSON.stringify(f.messages) }; },
  async saveHistory(input) {
    if (input.revision !== f.revision) throw new Error('stale');
    f.calls.push('save'); f.revision++; f.messages = JSON.parse(input.messagesJSON);
    return { ...input, revision: f.revision };
  },
  async addListener(_name, listener) { f.calls.push('listen'); f.listener = listener; return { async remove() { f.calls.push('remove'); f.listener = null; } }; },
  async answer(input) {
    f.calls.push('answer'); f.request = input;
    if (input.historyRevision !== f.revision) throw new Error('stale');
    return new Promise((resolve, reject) => {
      f.listener({ ...input, type: 'sources', citationsJSON: JSON.stringify([citation]) });
      f.listener({ ...input, type: 'delta', text: '本集解释了' });
      f.finish = () => { f.listener?.({ ...input, type: 'delta', text: finalText.slice('本集解释了'.length) }); resolve({ ...input, resultJSON: JSON.stringify(result(input.question)) }); };
      f.cancel = () => reject(new DOMException('Aborted', 'AbortError'));
    });
  },
  async cancel() { f.calls.push('cancel'); f.cancel?.(); },
};
const history = createEpisodeChatHistoryClient(bridge, () => {});
const answer = createEpisodeAnswerClient(bridge, history, () => {});
const models = async () => { f.calls.push('models'); return [{ capabilityID: 'fixture-cap', providerID: 'fixture', providerName: '测试供应商', destination: 'https://example.invalid/v1', model: 'fixture-model' }]; };
const webHistory = createWebEpisodeChatHistory(async (_url, init) => {
  const value = init?.method === 'PUT' ? JSON.parse(init.body) : null;
  const response = value ? await bridge.saveHistory({ episodeID: 7, revision: value.revision, messagesJSON: JSON.stringify(value.messages) }) : await bridge.history({ episodeID: 7 });
  return Response.json({ revision: response.revision, messages: JSON.parse(response.messagesJSON) });
});
const webPorts = { history: webHistory, stream: (request, signal, progress) => streamEpisodeAnswer(request, signal, progress, async () => {
  f.calls.push('answer');
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) {
    const send = event => controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
    send({ type: 'sources', citations: [citation] }); send({ type: 'delta', text: '本集解释了' });
    f.finish = () => { send({ type: 'delta', text: finalText.slice('本集解释了'.length) }); send({ type: 'done', result: result(request.question) }); controller.close(); };
  }, cancel() { f.calls.push('cancel'); } }), { headers: { 'Content-Type': 'text/event-stream' } });
}) };
function Fixture() {
  const [key, setKey] = useState(0), [visible, setVisible] = useState(true);
  f.remount = () => setKey(k => k + 1); f.unmount = () => setVisible(false);
  const onLocate = seconds => f.locates.push(seconds);
  return <LanguageProvider><main className="episode-layout"><div className="episode-workspace"><h1>隔离聊天测试单集</h1></div>
    {visible && (new URLSearchParams(location.search).get('mode') === 'web'
      ? <EpisodeChat key={key} episodeId={7} episodeTitle="隔离聊天测试单集" providerId={null} onLocate={onLocate} ports={webPorts} acquireKeyboard={acquireKeyboard} />
      : <DeviceEpisodeChat key={key} episodeID={7} title="隔离聊天测试单集" onLocate={onLocate} history={history} answer={answer} models={models} />)}
  </main></LanguageProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
