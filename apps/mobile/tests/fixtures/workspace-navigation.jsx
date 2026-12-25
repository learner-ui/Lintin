import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {useWorkspaceNavigation as before} from './generated-workspace-navigation-before';
import {useWorkspaceNavigationState as after} from '../../../../web/app/dashboard/episodes/[id]/use-workspace-navigation-state';
import {useSearchParams,router,readURL} from './workspace-navigation-route';
const mode=new URLSearchParams(location.search).get('fixture');window.navWrites=[];window.navScroll=[];window.navTabs=[];
const handoff=(mode)=>window.navScroll.push(mode),remember=(from,to)=>window.navTabs.push([from,to]);
function Fixture(){const searchParams=useSearchParams(),[key,setKey]=useState(undefined);
const options={episodeId:1,activeTime:37.8,workspaceReady:true,queueScrollHandoff:handoff,onBeforeTabChange:remember};
const nav=mode==='before'?before(options):after(options,{searchParams,router,readURL,locateRequestKey:key});
window.navTest=nav;window.repeatLocate=()=>setKey(crypto.randomUUID());
return <output>{JSON.stringify({tab:nav.effectiveWorkspaceTab,mode:nav.activeWorkspaceMode,last:nav.lastContentTab,locate:nav.transcriptLocateTarget,time:Number.isNaN(nav.requestedTime)?null:nav.requestedTime,reversed:nav.panesReversed})}</output>;}
createRoot(document.getElementById('root')).render(<Fixture/>);
