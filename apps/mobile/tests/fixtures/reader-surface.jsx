import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {TranscriptReader as Before} from './generated-reader-before';
import {TranscriptReader as After} from '../../../../web/app/dashboard/episodes/[id]/transcript-reader';
import {LanguageProvider} from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-transcript.css';
const params=new URLSearchParams(location.search),Component=params.get('mode')==='before'?Before:After;
const sentences=Array.from({length:25},(_,id)=>({id,start_seconds:id*2,end_seconds:id*2+2,text:`原文第${id}段。保持原来的逐字稿阅读体验。`,speaker:id<10?'A':'B',kind:'sentence',source:'transcript_raw'}));
function Fixture(){const [following,setFollowing]=useState(false);return <LanguageProvider><TranscriptReaderPlaceholder /></LanguageProvider>;
function TranscriptReaderPlaceholder(){return <Component sentences={sentences} activeTime={12} playing={false} episodeTitle="逐字稿对照节目" podcastTitle="测试播客"
seek={()=>{}} createClip={async()=>{}} onMessage={()=>{}} followPlayback={following} onFollowPlaybackChange={setFollowing} onLocateConsumed={()=>{}} />;}}
createRoot(document.getElementById('root')).render(<Fixture/>);
