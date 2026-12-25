import { createRoot } from 'react-dom/client';
import { EpisodeUnprocessedState as Before } from './generated-processing-before';
import { EpisodeUnprocessedState as After } from './generated-processing-after';
import { EpisodeProcessingSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-processing-surface';
import { presentASRState } from '../../src/asr/asr-presentation';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-unprocessed.css';

const text=(zh,_en)=>zh;
const params=new URLSearchParams(location.search), state=params.get('state'), mode=params.get('mode');
const job={job_id:'fixture',kind:'ASR_EPISODE_TRANSCRIPTION',status:state==='pending'?'PENDING':state==='failed'?'FAILED':'RUNNING',
  stage:'transcribing',activity:'transcribing',progress:42,progress_is_estimate:state!=='exact',error_message:'fixture failure',batch_index:2,batch_count:3};
const props={title:'测试节目',description:'测试说明',processingJob:['pending','running','exact','failed'].includes(state)?job:null,
  starting:state==='starting',completing:state==='completing',transcriptReady:state==='transcript',text,
  onRequestProcess:()=>{window.processingClicks=(window.processingClicks||0)+1;},onRetry:()=>{window.processingRetries=(window.processingRetries||0)+1;}};
const nativeStatus={pending:'PENDING',submitting:'SUBMITTING',remote:'WAITING_REMOTE',remoteError:'WAITING_REMOTE',failed:'FAILED',unknown:'FAILED',cancelled:'CANCELLED',completed:'COMPLETED'}[state];
const native={episodeID:1,transcriptRevision:1,task:nativeStatus?{id:'new',episodeID:1,status:nativeStatus,providerName:'测试服务',model:'chosen',hasRemoteTask:true,
  errorCode:state==='remoteError'?'PROVIDER_UNAVAILABLE':state==='unknown'?'SUBMISSION_OUTCOME_UNKNOWN':state==='failed'?'REMOTE_FAILED':null}:null,
  transcript:params.has('retained')||state==='completed'?{episodeID:1,taskID:'old',revision:1,rawSHA256:'a'.repeat(64),segmentCount:4,contentBytes:60,language:'zh'}:null};
const Component=mode==='before'?Before:After;
createRoot(document.getElementById('root')).render(<LanguageProvider>{mode==='native'
  ? <div className="episode-unprocessed"><EpisodeProcessingSurface {...presentASRState(native, native.knowledgeReady)} text={text} onAction={props.onRequestProcess} /></div>
  : <Component {...props} />}</LanguageProvider>);
