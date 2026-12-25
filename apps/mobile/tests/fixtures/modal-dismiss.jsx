import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EpisodeAddToListDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-add-to-list-dialog';
import { LibraryEpisodeControlSurface } from '../../../../web/app/dashboard/episodes/library-episode-control-surface';
import { LibraryPodcastControlDialog } from '../../../../web/app/dashboard/podcasts/library-podcast-control-dialog';
import { ListEditor } from '../../../../web/app/dashboard/lists/list-editor';
import { TranscriptTimeDialog } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-time-dialog';
import { PlayerSettingsDialog } from '../../../../web/components/PlayerSettingsDialog';
import { PlayerQueueDrawer } from '../../../../web/components/PlayerQueueDrawer';
import { LibraryControlSurface } from '../../../../web/components/LibraryControlSurface';
import { ShellPlatformProvider } from '../../../../web/components/ShellPlatform';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { useTimedPresence } from '../../../../web/components/use-timed-presence';
import '../../src/navigation/web-shell-styles';

const text = (zh, en) => en;
const Link = ({ href, ...props }) => <a href={href} {...props} />;
const lists = [{ id: 1, name: 'Apple', kind: 'episodes' }, { id: 2, name: 'Orange', kind: 'episodes' }];
const test = window.modalTest = { backgroundClicks: 0, actions: 0, closes: 0 };
const action = () => { test.actions++; };
function Fixture() {
  const [mode, setMode] = useState(null), opener = useRef(null);
  const settings = useTimedPresence(200), podcast = useTimedPresence(500), queue = useTimedPresence(500);
  const close = () => { test.closes++; setMode(null); settings.close(); podcast.close(); queue.close(); };
  function open(kind) { setMode(kind); if (kind === 'settings') settings.open(); if (kind === 'podcast') podcast.open(); if (kind === 'queue') queue.open(); }
  return <>
    <button data-background style={{position:'fixed',inset:0,width:'100vw',height:'100dvh'}} onClick={() => test.backgroundClicks++}>Underlying episode</button>
    <div style={{position:'relative',zIndex:2,margin:40,display:'flex',flexWrap:'wrap',gap:8}}>{['membership','actions','editor','time','settings','podcast','control','queue'].map(kind => <button ref={opener} key={kind} onClick={() => open(kind)}>Open {kind}</button>)}</div>
    <EpisodeAddToListDialog open={mode === 'membership'} episode={{title:'No.221 中国辣条江湖'}} lists={lists} currentListName="Apple" busy={false} text={text} onClose={close} onRefresh={async () => {}} onAssign={async () => { action(); close(); }} onCreate={async () => lists[0]} />
    <LibraryEpisodeControlSurface Link={Link} open={mode === 'actions'} episode={{id:1,title:'Episode actions',podcast_title:'Podcast'}} starred={false} completed={false} read={false} busy={false} error="" text={text} onClose={close} onMarkUnread={action} onPlayNow={action} onQueueNext={action} onQueueEnd={action} onToggleStar={action} onToggleComplete={action} onAddToList={() => setMode('membership')} onShare={action} />
    {mode === 'editor' && <ListEditor kind="episodes" onClose={close} onSave={async () => action()} />}
    {mode === 'time' && <TranscriptTimeDialog mode="jump" value={0} maximum={7200} returnFocusRef={opener} onClose={close} onApply={action} />}
    <PlayerSettingsDialog presence={settings.state} rate={1} volume={1} text={text} onClose={close} onRateChange={action} onVolumeChange={action} />
    {queue.isMounted && <PlayerQueueDrawer Link={Link} state={queue.state} current={null} currentTime={0} duration={0} queue={[]} onClose={close} onClear={async()=>{}} onPlayEpisode={action} onRemoveEpisode={async()=>{}} onRefresh={async()=>{}} onReorder={async()=>{}} onSave={async()=>{}} />}
    {podcast.isMounted && <LibraryPodcastControlDialog state={podcast.state} podcast={{id:1,title:'Podcast'}} starred={false} busy={false} error="" text={text} onClose={close} onToggleStar={action} onAddToList={action} onShare={action} onUnfollow={action} />}
    {mode === 'control' && <LibraryControlSurface title="Control" description="Fixture" drawerBelow={640} desktopClassName="library-list-dialog" drawerClassName="library-episode-help-dialog is-drawer" onClose={close}>{dismiss => <><button onClick={action}>Action</button><button onClick={dismiss}>Close</button></>}</LibraryControlSurface>}
  </>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><ShellPlatformProvider value={{pathname:"/dashboard/episodes",Link,Image:props=><img {...props}/>,back:()=>{},openHotkeys:()=>{}}}><Fixture /></ShellPlatformProvider></LanguageProvider>);
