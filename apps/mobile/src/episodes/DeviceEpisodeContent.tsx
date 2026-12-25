import type { RefObject, ReactNode } from 'react';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { EpisodeWorkspaceNavigation } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-navigation';
import { episodeWorkspaceTabs } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-tabs';
import type { EpisodeMetadata } from '../library/episode-reader';
import type { useDeviceWorkspaceNavigation } from './use-device-workspace-navigation';
import { DeviceEpisodeShownotes } from './DeviceEpisodeShownotes';

/** Shared Web navigation and content containers; native capabilities stay explicit. */
export function DeviceEpisodeContent({ episode, navigation, stickyNavRef, seek, reader, knowledge, clips }: {
  episode: EpisodeMetadata;
  navigation: ReturnType<typeof useDeviceWorkspaceNavigation>;
  stickyNavRef: RefObject<HTMLDivElement | null>;
  seek: (seconds: number) => void;
  reader: ReactNode;
  knowledge?: ReactNode;
  clips?: ReactNode;
}) {
  const { text } = useLanguage();
  const tabs = episodeWorkspaceTabs(text);
  const visibleTabs = navigation.activeWorkspaceMode === 'transcript' ? tabs.filter(([value]) => value !== 'transcript') : tabs;
  const tab = navigation.effectiveWorkspaceTab;
  return <>
    <EpisodeWorkspaceNavigation stickyNavRef={stickyNavRef} visibleTabs={visibleTabs} effectiveWorkspaceTab={tab}
      activeWorkspaceMode={navigation.activeWorkspaceMode} selectWorkspaceTab={navigation.selectWorkspaceTab}
      selectWorkspaceMode={navigation.selectWorkspaceMode} />
    <section className={`workspace-content workspace-content-${tab}`}>
      {tab === 'transcript' ? <div className="transcript-view">
        {reader}
      </div> : tab === 'shownotes' ? <DeviceEpisodeShownotes episode={episode} seek={seek} unprocessed={false} />
        : (['summary', 'keywords', 'mindmap', 'highlights'].includes(tab)) && knowledge ? knowledge
        : tab === 'clips' && clips ? clips
        : <p role="status">{text('云端', 'Cloud ')}{tabs.find(([value]) => value === tab)?.[1]}{text('尚未接入。', ' is not connected yet.')}</p>}
    </section>
  </>;
}
