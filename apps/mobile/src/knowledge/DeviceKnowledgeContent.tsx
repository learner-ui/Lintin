import { AIKnowledgeSummary } from '../../../../web/app/dashboard/episodes/[id]/episode-summary';
import { EpisodeKeywords } from '../../../../web/app/dashboard/episodes/[id]/episode-keywords';
import { EpisodeHighlights } from '../../../../web/app/dashboard/episodes/[id]/episode-highlights';
import { PodcastMindmap } from '../../../../web/components/PodcastMindmap';
import { nativeHighlightActions } from '../asr/NativeTranscriptReader';
import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types';
import type { KnowledgeDocument } from './knowledge-client';
import { shareDeviceTextFile } from '../library/native-library';
import { projectedMindmap } from '../../../../web/app/dashboard/episodes/[id]/episode-translation';
import './native-mindmap.css';
import type { EpisodeTranslationDisplayMode, EpisodeTranslationOutput } from '../../../../web/app/dashboard/episodes/[id]/episode-types';

export function DeviceKnowledgeContent({ tab, document, error, sentences, seek, locate, retry, episodeTitle, podcastTitle, podcastImageUrl, onNotice,
  savedHighlights = [], onDeleteHighlight,
  translation = null, translationMode = 'hidden' }: {
  tab: 'summary' | 'keywords' | 'mindmap' | 'highlights'; document: KnowledgeDocument | null; error: string; sentences: TranscriptSentence[];
  savedHighlights?: Array<{ id: number; episode_id: number; start_seconds: number; end_seconds: number; selected_text: string; note?: string | null; created_at: string }>;
  onDeleteHighlight?: (highlightId: number) => Promise<void>;
  translation?: EpisodeTranslationOutput | null; translationMode?: EpisodeTranslationDisplayMode;
  episodeTitle: string; podcastTitle: string; podcastImageUrl?: string | null; onNotice: (message: string) => void;
  seek: (seconds?: number | null) => void; locate: (seconds?: number | null, anchor?: HTMLElement | null) => void; retry: () => void;
}) {
  if (error) return <div role="alert"><p>{error}</p><button className="settings-secondary-button" onClick={retry}>重试读取</button></div>;
  if (!document) return <p role="status">本集尚无已保存的 AI 内容，请点击“AI 处理”生成。</p>;
  const output = document.artifact.output;
  if (tab === 'mindmap') {
    // Web workspace projection: translated labels follow the source tree; hidden mode keeps the episode title.
    const mindmap = output.mindmap ? projectedMindmap(output.mindmap, translation?.mindmap, translationMode) : {};
    return <PodcastMindmap mindmap={mindmap} translationMode={translationMode}
      episodeTitle={translationMode === 'hidden' || !output.mindmap ? episodeTitle : mindmap.name} locate={locate}
      onDownload={(blob, fileName) => {
        // Same SVG/Markdown as the Web download, through the Share Sheet; a dismissed sheet is not an error.
        void blob.text().then(text => shareDeviceTextFile(text, fileName)).catch(error => {
          if (!(error instanceof DOMException && error.name === 'AbortError')) onNotice(error instanceof Error ? error.message : '导图分享未完成。');
        });
      }} />;
  }
  if (tab === 'highlights') return <EpisodeHighlights episodeTitle={episodeTitle} podcastTitle={podcastTitle}
    podcastImageUrl={podcastImageUrl} aiHighlights={output.highlights} savedHighlights={savedHighlights.map(item => ({ ...item, note: item.note ?? '' }))}
    sentences={document.sourceAvailable ? sentences : []} seek={seek} locate={locate} onNotice={onNotice}
    onDelete={async highlightId => {
      if (!onDeleteHighlight) throw new Error('暂不支持删除该高亮。');
      await onDeleteHighlight(highlightId);
    }} highlightActions={nativeHighlightActions}
    translatedHighlights={translation?.highlights} translationMode={translationMode} />;
  return tab === 'summary'
    ? <AIKnowledgeSummary artifact={document.artifact} sentences={sentences} seek={seek} locate={locate}
      translation={translation} translationMode={translationMode} />
    : <EpisodeKeywords aiKeywords={document.artifact.output.keywords} fallbackKeywords={[]} segments={[]}
      translatedKeywords={translation?.keywords} translationMode={translationMode} />;
}
