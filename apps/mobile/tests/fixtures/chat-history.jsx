import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useEpisodeChatHistory } from '../../../../web/app/dashboard/episodes/[id]/use-episode-chat-history';
import { createWebEpisodeChatHistory } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-history';
import { createEpisodeChatHistoryClient } from '../../src/chat/episode-chat-history-client';

const fixture = window.chatHistoryFixture = { revision: 0, messages: [], calls: [], fail: false };
const bridge = {
  async history({ episodeID }) {
    fixture.calls.push('read');
    return { episodeID, revision: fixture.revision, messagesJSON: JSON.stringify(fixture.messages) };
  },
  async saveHistory(input) {
    fixture.calls.push('save');
    if (fixture.fail) throw new Error('storage failure');
    if (input.revision !== fixture.revision) throw new Error('stale revision');
    fixture.revision++; fixture.messages = JSON.parse(input.messagesJSON);
    return { ...input, revision: fixture.revision };
  },
};
const port = new URLSearchParams(location.search).get('mode') === 'web'
  ? createWebEpisodeChatHistory(async (_url, init) => {
    try {
      const input = init?.method === 'PUT' ? JSON.parse(init.body) : null;
      const value = input
        ? await bridge.saveHistory({ episodeID: 7, revision: input.revision, messagesJSON: JSON.stringify(input.messages) })
        : await bridge.history({ episodeID: 7 });
      return Response.json({ revision: value.revision, messages: JSON.parse(value.messagesJSON) });
    } catch (error) { return Response.json({ detail: error.message }, { status: 409 }); }
  })
  : createEpisodeChatHistoryClient(bridge, () => undefined);

function History() {
  const history = useEpisodeChatHistory(7, port);
  useEffect(() => { fixture.history = history; });
  return <output id="state">{JSON.stringify({ ready: history.ready, messages: history.messages, error: history.historyError })}</output>;
}
function Fixture() {
  const [revision, setRevision] = useState(0);
  useEffect(() => { fixture.remount = () => setRevision(n => n + 1); }, []);
  return <History key={revision} />;
}
createRoot(document.getElementById('root')).render(<Fixture />);
