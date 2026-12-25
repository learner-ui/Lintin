import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { MobileShell } from '../../src/navigation/MobileShell';
import { SearchWorkbenchSurface } from '../../../../web/app/dashboard/search/search-workbench-surface';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/global-search.css';

const query = '半拿铁';
const prepare = async () => ({ payload: { query, transcripts: [], counts: { episodes: 1, podcasts: 1, transcripts: 0 },
  episodes: [{ id: 1, podcast_id: 2, title: '番外 15：半拿铁的示例标题', podcast_title: '半拿铁 | 商业沉浮录',
    published_at: '2026-06-18', description: '这段示例说明包含半拿铁，用于高亮样式验证。', duration_seconds: 900,
    completed: 0, transcript_status: 'missing' }],
  podcasts: [{ id: 2, title: '半拿铁 | 商业沉浮录', description: '来杯半拿铁，边喝边聊。', episode_count: 1 }],
}, directoryEpisodes: [], directoryPodcasts: [], directoryError: null });

function Fixture() {
  const [url, setURL] = useState('/dashboard/search?q=半拿铁&tab=episodes');
  return <MobileShell pathname="/dashboard/search" navigate={setURL} back={() => {}} openHotkeys={() => {}}>
    <SearchWorkbenchSurface prepare={prepare} routeQuery={query} requestedTab={new URL(url, location.origin).searchParams.get('tab')}
      navigation={{ push: setURL, replace: setURL }} />
  </MobileShell>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture /></LanguageProvider>);
