import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import * as before from './generated-episode-panels-before';import * as after from './generated-episode-panels-after';
import {EpisodeWorkspaceFrame} from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-frame';
import {LanguageProvider} from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';import '../../../../web/app/episode-transcript.css';
const query=new URLSearchParams(location.search),panels=query.get('variant')==='before'?before:after;
const sentences=Array.from({length:30},(_,id)=>({id,start_seconds:id*2,end_seconds:id*2+2,text:'原逐字稿分栏与滚动表面 '+id,speaker:'A',kind:'sentence',source:'transcript_raw'}));
const detail={title:'原播放中心',episode:{id:1,title:'原播放中心',podcast_title:'测试播客',duration_seconds:120},media:{kind:'audio'}};
function Fixture(){const [mode,setMode]=useState(query.get('panel')),[reversed,setReversed]=useState(false);window.reversePane=()=>setReversed(v=>!v);return <LanguageProvider><EpisodeWorkspaceFrame mode={mode} reversed={reversed} ready><div className="episode-workspace"><header className="episode-hero"><h1>原单集工作区</h1></header><section className="workspace-content"><p>现有正文表面。</p></section></div>{mode==='transcript'?<panels.WorkspaceTranscriptPanel sentences={sentences} activeTime={0} playing={false} episodeTitle="原播放中心" podcastTitle="测试播客" seek={()=>{}} createClip={async()=>{}} onMessage={()=>{}} followPlayback={false} onFollowPlaybackChange={()=>{}} onLocateConsumed={()=>{}} close={()=>setMode('content')} swap={window.reversePane}/>:mode==='player'?<panels.WorkspacePlayerPanel detail={detail} activeTime={30} openTranscript={()=>setMode('transcript')} swap={window.reversePane}/>:null}</EpisodeWorkspaceFrame></LanguageProvider>;}
createRoot(document.getElementById('root')).render(<Fixture/>);