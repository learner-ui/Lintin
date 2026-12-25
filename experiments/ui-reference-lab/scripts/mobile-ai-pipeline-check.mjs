import assert from 'node:assert/strict';
import { mkdirSync,writeFileSync,readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { contextOptions,widths } from './mobile-parity-helpers.mjs';
const out=new URL('../artifacts/2026-09-29-ai-pipeline/',import.meta.url);mkdirSync(out,{recursive:true});
const vector=JSON.parse(readFileSync(new URL('../../../apps/mobile/native/Tests/LintinCoreTests/Resources/ReadingEditParity.json',import.meta.url))).cases.find(c=>c.name==='pipeline-faithful');
const browser=await chromium.launch({channel:'chrome',headless:true});const results=[];
try {for(const width of widths){
 const context=await browser.newContext(contextOptions(width));
 await context.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await nativeFixture(page,{id:7,title:'AI 流程回归',description:'公开测试文字'});
 await page.addInitScript(({output,sources})=>{
  const cap=window.Capacitor,original=cap.nativePromise;
  cap.PluginHeaders.push({name:'SystemBars',methods:[{name:'setStyle',rtype:'promise'}]},{name:'Keyboard',methods:[{name:'setAccessoryBarVisible',rtype:'promise'},{name:'addListener',rtype:'callback'},{name:'removeListener',rtype:'promise'}]});
  cap.PluginHeaders.find(p=>p.name==='LintinASR').methods.push({name:'start',rtype:'promise'});
  cap.PluginHeaders.find(p=>p.name==='LintinKnowledge').methods.push({name:'start',rtype:'promise'},{name:'content',rtype:'promise'});
  const p=window.pipelineTest={asr:{episodeID:7,transcriptRevision:0,task:null,transcript:null},knowledge:{episodeID:7,generation:0,sourceAvailable:false,sourceKind:'canonical_asr',status:'EMPTY'},starts:[],failAI:false};
  const profile={configuration:{id:'00000000-0000-4000-8000-000000000001',scope:'asr',provider:'elevenLabs',name:'Test ASR',baseURL:'https://api.elevenlabs.io/v1',model:'scribe_v2',enabled:true,apiMode:'auto',reasoningEffort:'default'},revision:1,hasCredential:true,active:true};
  cap.nativePromise=async(plugin,method,input)=>{
   if(plugin==='SystemBars'||plugin==='Keyboard')return {};
   if(plugin==='LintinProviders'&&method==='listProviders')return {profiles:[profile]};
   if(plugin==='LintinASR'&&method==='episodeState')return {state:structuredClone(p.asr)};
   if(plugin==='LintinASR'&&method==='start'){
    p.starts.push({plugin,method,input});
    // Reproduce the real submission window: the first poll sees no native task yet.
    await new Promise(r=>setTimeout(r,350));
    p.asr.task={id:input.requestID,episodeID:7,status:'WAITING_REMOTE',providerName:'Test ASR',model:'scribe_v2',hasRemoteTask:true,errorCode:null};
    return {state:structuredClone(p.asr)};
   }
   if(plugin==='LintinKnowledge'&&method==='models')return {models:[{capabilityID:'cap-1',providerID:'provider',model:'model',providerName:'Test',destination:'fixture'}]};
   if(plugin==='LintinKnowledge'&&method==='episodeState')return {state:structuredClone(p.knowledge)};
   if(plugin==='LintinKnowledge'&&method==='start'){
    p.starts.push({plugin,method,input});if(p.failAI)throw Error('测试：AI 提交响应中断');
    p.knowledge={...p.knowledge,sourceAvailable:true,status:'PENDING',taskID:input.requestID};return {state:structuredClone(p.knowledge)};
   }
   if(plugin==='LintinKnowledge'&&method==='content')return {content:{episodeID:7,bundleID:p.knowledge.bundleID,providerID:'provider',model:'model',promptVersion:'fixture',inputSHA256:'fixture',publishedAt:1790467200,sourceAvailable:true,json:JSON.stringify(output)}};
   if(plugin==='LintinASR'&&method==='segments')return {...input,segments:sources.slice(input.offset,input.offset+input.limit).map((s,i)=>({index:input.offset+i,start:s.start_seconds,end:s.start_seconds+1,text:s.text,speaker:null}))};
   return original(plugin,method,input);
  };
 },{output:vector.output.resolved,sources:vector.arguments.segments});
 await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7');
 await page.getByRole('button',{name:'AI 处理',exact:true}).click();
 await page.waitForFunction(()=>window.pipelineTest.asr.task?.status==='WAITING_REMOTE').catch(async error=>{console.log(await page.locator('.episode-unprocessed-cta').innerText(),await page.evaluate(()=>window.pipelineTest));throw error;});
 assert.equal(await page.locator('.episode-process-dialog, .content-management-dialog').count(),0);
 await page.waitForTimeout(2300);
 assert.equal(await page.evaluate(()=>window.pipelineTest.starts.length),1);
 await page.evaluate(()=>{const p=window.pipelineTest;p.asr.task.status='COMPLETED';p.asr.transcriptRevision=1;p.asr.transcript={episodeID:7,taskID:p.asr.task.id,revision:1,rawSHA256:'a'.repeat(64),language:'zh',segmentCount:1,contentBytes:20};});
 await page.waitForFunction(()=>window.pipelineTest.starts.some(c=>c.plugin==='LintinKnowledge')).catch(async error=>{console.log(await page.locator('.episode-unprocessed-cta').innerText(),await page.evaluate(()=>localStorage.getItem('lintin.episodeAIAfterTranscript')));throw error;});
 await page.getByText('正在生成本集内容',{exact:false}).first().waitFor();
 assert.equal(await page.evaluate(()=>window.pipelineTest.starts.filter(c=>c.plugin==='LintinASR').length),1);
 assert.equal(await page.evaluate(()=>window.pipelineTest.starts.filter(c=>c.plugin==='LintinKnowledge').length),1);
 await page.evaluate(()=>{const p=window.pipelineTest;p.knowledge.status='PUBLISHED';p.knowledge.bundleID=p.knowledge.taskID;p.knowledge.generation=1;});
 await page.locator('.summary-view').waitFor();
 assert.equal(await page.locator('.summary-lead').textContent(),vector.output.resolved.summary);
 assert.equal(await page.locator('.episode-unprocessed-cta').count(),0);
 // Same global player DOM used by production must actually hide above the keyboard.
 await page.evaluate(async()=>{await window.Capacitor.nativePromise('LintinLibrary','playEpisode',{episodeID:7});});
 await page.locator('.global-player').waitFor();
 await page.evaluate(()=>document.documentElement.dataset.nativeKeyboard='open');
 assert.equal(await page.locator('.global-player').evaluate(e=>getComputedStyle(e).visibility),'hidden');
 await page.evaluate(()=>delete document.documentElement.dataset.nativeKeyboard);
 assert.equal(await page.locator('.global-player').evaluate(e=>getComputedStyle(e).visibility),'visible');
 if(width===390)await page.screenshot({path:new URL('processing-390.png',out).pathname});
 await page.waitForTimeout(3000);assert.deepEqual(errors,[]);
 results.push({width,pass:true,starts:await page.evaluate(()=>window.pipelineTest.starts.map(c=>c.plugin))});
 console.log('PASS',width);await context.close();
}}finally{await browser.close();writeFileSync(new URL('report.json',out),JSON.stringify(results,null,2));}
