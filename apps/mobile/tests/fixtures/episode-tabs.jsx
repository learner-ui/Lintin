import {createRoot} from 'react-dom/client';
import {useRef,useState} from 'react';
import {EpisodeWorkspaceNavigation as Before} from './generated-episode-tabs-before';
import {EpisodeWorkspaceNavigation as After} from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-navigation';
import {episodeWorkspaceTabs} from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-tabs';
import {LanguageProvider,useLanguage} from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';
const params=new URLSearchParams(location.search),Component=params.get('mode')==='before'?Before:After;
function Fixture(){const {text}=useLanguage(),ref=useRef(null),[tab,setTab]=useState('summary'),[mode,setMode]=useState('content');
return <div className="episode-workspace"><Component stickyNavRef={ref} visibleTabs={episodeWorkspaceTabs(text)} effectiveWorkspaceTab={tab} activeWorkspaceMode={mode} selectWorkspaceTab={setTab} selectWorkspaceMode={setMode}/><section className={`workspace-content workspace-content-${tab}`}><p>相同的正文与导航基线。</p></section></div>;}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture/></LanguageProvider>);
