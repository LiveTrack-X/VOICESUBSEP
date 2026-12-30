import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { Script } from "node:vm";
import { createServer } from "node:http";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { expect, it } from "vitest";

const workspace = process.cwd(), electron = path.join(workspace, "node_modules", "electron", "dist", "electron.exe");

it.runIf(process.platform === "win32" && existsSync(electron))("submits vocabulary arrays from the real overlap form and blocks invalid terms", async () => {
  const scratchRoot = path.resolve(workspace, ".tmp");
  await mkdir(scratchRoot, { recursive: true });
  const temporary = await mkdtemp(path.join(scratchRoot, "speech-tools-dom-"));
  await mkdir(path.join(temporary, "user-data"));
  const built = path.join(temporary, "built");
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (/^\/api\/speech-tools\/jobs\/[a-f0-9]{32}\/audio\/(original|stream-[12])\.wav$/u.test(pathname)) {
      // Local PCM silence exercises Chromium playback without storing a recording.
      const samples=41600, body=Buffer.alloc(44+samples*2);
      body.write("RIFF"); body.writeUInt32LE(body.length-8,4); body.write("WAVEfmt ",8);
      body.writeUInt32LE(16,16); body.writeUInt16LE(1,20); body.writeUInt16LE(1,22);
      body.writeUInt32LE(16000,24); body.writeUInt32LE(32000,28); body.writeUInt16LE(2,32);
      body.writeUInt16LE(16,34); body.write("data",36); body.writeUInt32LE(samples*2,40);
      res.setHeader("Content-Type","audio/wav"); res.end(body); return;
    }
    const target = path.resolve(built, `.${decodeURIComponent(pathname)}`);
    if (!target.startsWith(`${built}${path.sep}`)) { res.writeHead(404); res.end(); return; }
    try { const body = await readFile(target); res.setHeader("Content-Type", target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "text/html"); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  try {
    await writeFile(path.join(temporary, "index.html"), '<!doctype html><html><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
    await writeFile(path.join(temporary, "entry.tsx"), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SpeechToolsDialog} from '/src/components/SpeechToolsDialog.tsx';
import {I18nProvider} from '/src/i18n.tsx';
import {createProject} from '/src/domain.ts';
import {enrollVoiceReference,appendOverlapCandidates} from '/src/speechTools.ts';

import '/src/styles.css';
import '/src/theme.css';
const media={id:'a'.repeat(32),name:'fixture.wav',duration:12,audioTracks:[{index:0,label:'한국어 대화 · 혼합 트랙',channels:1}],url:'/api/media/'+ 'a'.repeat(32)+'/file',sha256:'b'.repeat(64),bytes:4};
const initial={...createProject(2),mediaName:'fixture.wav',duration:12,mediaIdentity:{sha256:media.sha256,bytes:4},vocabulary:[]};
initial.captions=[{id:'reference-a',start:0,end:3,text:'확인한 첫 번째 목소리 기준 구간',speakerId:'speaker-1',reviewed:true,reasons:[]},{id:'reference-b',start:4,end:7,text:'확인한 두 번째 목소리 기준 구간',speakerId:'speaker-2',reviewed:true,reasons:[]},{id:'unassigned',start:8,end:10,text:'목소리를 비교할 미배정 구간',speakerId:null,reviewed:false,reasons:['unassigned']}];
const source=new File([new Uint8Array(4)],'fixture.wav');
window.__speechProbe={calls:[],jobs:{},initial};
window.fetch=async(url,options={})=>{
 const probe=window.__speechProbe;
 let value={};
 if(url==='/api/speech-tools/status')value={voice:{runtimeAvailable:true,ready:true,issue:null},overlap:{runtimeAvailable:true,ready:true,issue:null},mossformer2:{runtimeAvailable:true,ready:true,issue:null}};
 else if(url==='/api/speech-tools/retranscription-models')value=probe.guided?['whisper-small']:[];
 else if(url==='/api/media'||url==='/api/media/'+media.id)value=media;
 else if(url==='/api/speech-tools/jobs'){
  const body=JSON.parse(options.body);probe.calls.push(body);
  const id=probe.calls.length.toString(16).padStart(32,'0');
  probe.jobs[id]={id,kind:body.kind,status:body.kind==='overlap-recovery'?'failed':'completed',stage:'done',progress:1,result:{},error:'fixture stops after request capture'};value={id};
  if(probe.guided && body.kind==='overlap-recovery'){
   const root='/api/speech-tools/jobs/'+id+'/audio/';
   const streams=[0,1].map(index=>({index,audioUrl:root+'stream-'+(index+1)+'.wav',
     captions:[{id:'c'+index,start:body.start+1,end:body.start+1.4,text:index?'새로 확인한 대사':'목소리를 비교할 미배정 구간',
     speakerId:null,reviewed:false,reasons:['unassigned','overlap']}],
     voiceMatch:index?{reason:'candidate',recommendedSpeakerId:'speaker-2',scores:[{speakerId:'speaker-2',similarity:.86},{speakerId:'speaker-1',similarity:.45}]}:undefined}));
   probe.jobs[id]={id,kind:body.kind,status:'completed',stage:'done',progress:1,result:{
     ...body,edgeStreams:[0,1],originalUrl:root+'original.wav',warnings:[],streams,model:body.separator==='mossformer2'?'alibabasglab/MossFormer2_SS_16K':'speechbrain/sepformer-wsj02mix',
     revision:body.separator==='mossformer2'?'407cb030cd66340918ebb6c8cc63b18f8592cdbe':'3a2826343a10e2d2e8a75f79aeab5ff3a2473531'}};
  }
 }else if(/^\\/api\\/speech-tools\\/jobs\\/[a-f0-9]{32}$/.test(url)&&!options.method)value=probe.jobs[url.split('/').at(-1)];
 return new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
};
function App(){const [project,setProject]=React.useState(initial);window.__project=project;window.__review=()=>{
 window.__speechProbe.guided=true;
 const enrolled=enrollVoiceReference(enrollVoiceReference(initial,'reference-a',0),'reference-b',0);
 setProject({...enrolled,overlapReview:{audioTrack:0,ranges:[8,10.2].map(start=>({start,end:start+.6,speakerIds:['speaker-1','speaker-2'],edgeSpeakers:['speaker-1','speaker-2']}))}});
};window.__removeSecond=()=>setProject(p=>({...p,voiceReferences:p.voiceReferences?.slice(0,1),overlapReview:{...p.overlapReview,ranges:p.overlapReview.ranges.map((r,i)=>i===1?{...r,status:undefined}:r)}}));
window.__leave=()=>setProject(initial);window.__setVocabulary=terms=>setProject(p=>({...p,vocabulary:terms}));return <I18nProvider><SpeechToolsDialog key={String(!!project.overlapReview)} initialTab={project.overlapReview?"overlap":"voice"} project={project} session={1} file={source} selectedCaptionId={null} onClose={()=>{}} onUpdate={setProject} onApplyVoice={()=>{}} onApplyOverlap={(snapshot,result,choices,review)=>setProject(p=>appendOverlapCandidates(p,snapshot,1,result,choices,review))}/></I18nProvider>}
createRoot(document.getElementById('root')).render(<App/>);
`);
    await writeFile(path.join(temporary, "main.cjs"), `
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));
const url=process.env.VOICESUBSEP_SPEECH_DOM_URL,output=process.env.VOICESUBSEP_SPEECH_DOM_RESULT;
fs.writeFileSync(output,JSON.stringify({stage:'main'}));
app.whenReady().then(async()=>{
 fs.writeFileSync(output,JSON.stringify({stage:'ready'}));
 const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
 fs.writeFileSync(output,JSON.stringify({stage:'window'}));
 const logs=[];win.webContents.on('console-message',(_event,...args)=>logs.push(args.join(' ')));
 const js=code=>win.webContents.executeJavaScript(code,true);
 const capture=async name=>{await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');fs.writeFileSync(path.join(process.env.VOICESUBSEP_SPEECH_DOM_SCREENSHOTS,name+'.png'),(await win.webContents.capturePage()).toPNG());};
 const layout=async()=>js("(()=>{const footer=document.querySelector('.speech-tools > .dialog-actions').getBoundingClientRect();return {overflow:document.documentElement.scrollWidth>innerWidth,footerVisible:footer.top>=0&&footer.bottom<=innerHeight}})()");
 const wait=async code=>{const end=Date.now()+12000;while(Date.now()<end){if(await js(code))return;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out: '+code);};
 const button=text=>"[...document.querySelectorAll('button')].find(el=>el.textContent==="+JSON.stringify(text)+")";
 const setText=async value=>js("(()=>{const el=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,"+JSON.stringify(value)+");el.dispatchEvent(new Event('input',{bubbles:true}));})()");
 try{
  await win.loadURL(url);
  fs.writeFileSync(output,JSON.stringify({stage:'loaded',url}));
  await wait("document.querySelectorAll('[role=tab]').length===2 && !!window.__speechProbe");
  win.setContentSize(1280,900);await capture('desktop-confirmed-voices');
  await js(button('겹침 복원 실험')+'.click()');
  await wait('!!document.querySelector("textarea")');
  await capture('desktop-overlap-experiment');
  await wait(button('겹침·전사 모델 준비')+' && !'+button('겹침·전사 모델 준비')+'.disabled');
  await js(button('겹침·전사 모델 준비')+'.click()');
  await wait(button('선택 구간 겹침 복원')+' && !'+button('선택 구간 겹침 복원')+'.disabled');
  await js(button('선택 구간 겹침 복원')+'.click()');
  await wait("window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').length===1");
  await wait('!'+button('선택 구간 겹침 복원')+'.disabled');
  await setText('VOICESUBSEP\\nKAS\\nVOICESUBSEP');
  await new Promise(r=>setTimeout(r,100));
  await js(button('선택 구간 겹침 복원')+'.click()');
  await wait("window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').length===2");
  await wait('!'+button('선택 구간 겹침 복원')+'.disabled');
  await setText('x'.repeat(51));
  await new Promise(r=>setTimeout(r,100));
  await js(button('선택 구간 겹침 복원')+'.click()');
  await new Promise(r=>setTimeout(r,150));
  await js(button('겹침·전사 모델 준비')+'.click()');
  await new Promise(r=>setTimeout(r,100));
  const data=await js("(()=>{const calls=window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery');return {empty:calls[0].vocabulary,terms:calls[1].vocabulary,invalidBlocked:calls.length===2,invalidPrepareBlocked:window.__speechProbe.calls.filter(c=>c.kind==='prepare-overlap').length===1,projectVocabulary:window.__speechProbe.initial.vocabulary}})()");
  await js("window.__setVocabulary(['Saved term'])");
  await wait("document.querySelector('textarea').value==='Saved term'");
  data.savedReset=await js("document.querySelector('textarea').value");
  win.setContentSize(390,844);await capture('narrow-overlap-experiment');data.narrowOverlap=await layout();
  await js("document.querySelector('.speech-tools-scroll').scrollTop=document.querySelector('.speech-tools-scroll').scrollHeight");
  await capture('narrow-overlap-bottom');
  data.overlapRunReachable=await js("(()=>{const el="+button('선택 구간 겹침 복원')+";const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()");
  await js(button('확인한 목소리')+'.click()');
  await capture('narrow-confirmed-voices');data.narrowVoice=await layout();
  await js("document.querySelector('.speech-tools-scroll').scrollTop=document.querySelector('.speech-tools-scroll').scrollHeight");
  await capture('narrow-confirmed-voices-bottom');
  win.setContentSize(1280,1100);await js("window.__review()");
  await wait("!!document.querySelector('.overlap-review-nav')");
  await wait("!!document.querySelector('.overlap-recover:not(:disabled)')");
  data.defaultModel=await js("document.querySelector('.overlap-model').value");
  await js("(()=>{const el=document.querySelector('.overlap-model');el.value='mossformer2';el.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await wait("document.querySelector('.overlap-model').value==='mossformer2'");
  await js("document.querySelector('.overlap-auto-next').click();document.querySelector('.overlap-recover').click()");
  await wait("!!document.querySelector('.overlap-apply:not(:disabled)')");
  await js(button('원음 듣기')+'.click()');
  await new Promise(r=>setTimeout(r,80));
  data.retainedAfterListen=await js("!!document.querySelector('.overlap-apply:not(:disabled)') && !window.__speechProbe.calls.some(c=>c.kind==='voice-preview')");
  await wait("Array.from(document.querySelectorAll('.overlap-comparison audio')).every(a=>a.readyState>=1)");
  await js("document.querySelectorAll('.overlap-comparison audio').forEach(a=>{a.pause();a.currentTime=0})");
  data.audioControls=await js("Array.from(document.querySelectorAll('.overlap-comparison audio')).map(a=>a.clientHeight)");
  await capture('overlap-guided');
  data.auditionButtons=await js("Array.from(document.querySelectorAll('.overlap-listen')).map(e=>e.getAttribute('aria-keyshortcuts'))");
  if(data.auditionButtons.length===3){
    await js("document.querySelectorAll('.overlap-listen')[2].click()");
    await wait("document.querySelectorAll('.overlap-comparison audio')[2].currentTime>0 && document.querySelectorAll('.overlap-listen')[2].getAttribute('aria-pressed')==='true'");
    await js("document.querySelectorAll('.overlap-listen')[1].click()");
    await wait("document.querySelectorAll('.overlap-comparison audio')[2].paused && !document.querySelectorAll('.overlap-comparison audio')[1].paused");
    await js("document.querySelectorAll('.overlap-listen')[1].click()");
    await wait("Array.from(document.querySelectorAll('.overlap-comparison audio')).every(a=>a.paused)");
  }
  data.nextPrepared=await js("[document.querySelector('.overlap-preparation')?.dataset.state,window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').map(c=>c.start).slice(2),window.__project.captions.length]");
  data.guided=await js("(()=>{const calls=window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery');const last=calls[2];return [last.start,last.end,last.references.length,document.querySelectorAll('.speech-tools-recovered-row input:checked').length,document.querySelector('.speech-tools-recovered-row input:checked').closest('.speech-tools-recovered-row').querySelector('select').value,window.__project.captions.length]})()");
  await js("document.querySelector('.speech-tools-card:last-of-type .overlap-speaker-buttons button').click()");
  data.batchVoice=await js("document.querySelector('.speech-tools-recovered-row input:checked').closest('.speech-tools-recovered-row').querySelector('select').value");
  await js("document.querySelector('.speech-tools-card:last-of-type .overlap-speaker-buttons button:nth-of-type(2)').click()");
  win.setContentSize(390,844);await capture('overlap-guided-narrow');data.guidedLayout=await layout();
  data.keys=await js("(()=>{const dialog=document.querySelector('[role=dialog]');const press=(target,key,mods={})=>!target.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,...mods}));const textarea=dialog.querySelector('textarea');return [press(textarea,'1'),press(textarea,'Enter',{ctrlKey:true}),press(dialog,'Enter',{repeat:true,ctrlKey:true}),press(dialog,'Enter',{isComposing:true,ctrlKey:true}),press(dialog,'Enter')]})()");
  data.audioKeys=[];
  for(const key of ['0','1','2']) {
    const handled=await js("!document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{key:'"+key+"',bubbles:true,cancelable:true}))");
    await wait("Array.from(document.querySelectorAll('.overlap-comparison audio')).every((a,i)=>i==="+key+"?!a.paused && a.currentTime>0:a.paused)");
    data.audioKeys.push(handled);
  }
  data.appliedByKey=await js("!document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter',ctrlKey:true}))");
  if(!data.appliedByKey) await js("document.querySelector('.overlap-apply').click()");
  await wait("window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').length===4 && window.__project.captions.length===4");
  await wait("!!document.querySelector('.overlap-check:not(:disabled)')");
  await wait("!!document.querySelector('.overlap-apply')");
  data.timing=await js("Array.from(document.querySelectorAll('.speech-tools-recovered-row select')).map(el=>el.value)");
  data.comparisonVisible=await js("(()=>{const box=document.querySelector('.speech-tools-scroll').getBoundingClientRect();const r=document.querySelector('.overlap-comparison').getBoundingClientRect();return r.top>=box.top-1 && r.top+72<box.bottom})()");
  await js("document.querySelector('.overlap-from-timing')?.click()");
  await new Promise(r=>setTimeout(r,100));
  data.timingResult=await js("Array.from(document.querySelectorAll('.speech-tools-recovered-row select')).map(el=>el.value)");
  await js("document.querySelector('.overlap-check').click()");
  await wait("window.__project.overlapReview.ranges[1].status==='checked'");
  data.models=await js("window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').map(c=>c.separator)");
  data.guidedResult=await js("[window.__project.overlapReview.ranges.map(r=>r.status),window.__project.captions.find(c=>c.id==='unassigned').text,window.__project.captions.find(c=>c.id.startsWith('overlap-')).speakerId,window.__project.captions.find(c=>c.id.startsWith('overlap-')).reviewed]");
  data.completed=await js("!!document.querySelector('.overlap-complete') && !document.querySelector('.overlap-recover:not(:disabled)')");
  await js("window.__removeSecond()");
  await new Promise(r=>setTimeout(r,200));
  data.guide=await js("!!document.querySelector('.overlap-find-voice')");
  if(data.guide){
    await js("document.querySelector('.overlap-find-voice').click()");
    await wait("!!document.querySelector('.speech-tools-reference-list')");
    data.suggested=await js("[document.querySelector('.speech-tools-card select').value,window.__project.voiceReferences.length]");
  }
  await js("window.__leave()");
  await wait("!document.querySelector('.overlap-review-nav')");
  await js("window.__review()");
  await wait("!!document.querySelector('.overlap-recover:not(:disabled)')");
  data.reopened=await js("[document.querySelector('.overlap-model').value,document.querySelector('.overlap-auto-next').checked,window.__speechProbe.calls.filter(c=>c.kind==='overlap-recovery').length]");
  fs.writeFileSync(output,JSON.stringify(data));app.exit(0);
 }catch(error){fs.writeFileSync(output,JSON.stringify({error:String(error),stack:error.stack,logs,body:await js('document.body.innerText').catch(()=>null)}));app.exit(1);}
}).catch(error=>{fs.writeFileSync(output,JSON.stringify({error:String(error)}));app.exit(1)});
`);
    new Script(await readFile(path.join(temporary, "main.cjs"), "utf8"), { filename: "speech-tools-dom-main.cjs" });
    await build({ root: workspace, configFile: false, plugins: [react()], logLevel: "error", build: { outDir: built, emptyOutDir: true,
      rollupOptions: { input: path.join(temporary, "index.html") } } });
    await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing DOM test server address");
    const entry = path.relative(workspace, path.join(temporary, "index.html")).split(path.sep).join("/");
    const resultPath = path.join(temporary, "result.json"), env = { ...process.env };
    env.VOICESUBSEP_SPEECH_DOM_URL = `http://127.0.0.1:${address.port}/${entry}`;
    env.VOICESUBSEP_SPEECH_DOM_RESULT = resultPath;
    const screenshots = path.resolve(workspace, "tmp", "speech-tools-ui");
    await mkdir(screenshots, { recursive: true });
    env.VOICESUBSEP_SPEECH_DOM_SCREENSHOTS = screenshots;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS; delete env.NODE_CHANNEL_FD; delete env.NODE_CHANNEL_SERIALIZATION_MODE; delete env.NODE_UNIQUE_ID;
    await writeFile(path.join(temporary, "launch.cjs"), "const {spawn}=require('node:child_process');const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;const c=spawn(process.argv[2],process.argv.slice(3),{env,windowsHide:true,stdio:'inherit'});c.on('error',e=>{console.error(e);process.exit(1)});c.on('exit',code=>process.exit(code===0?0:1));");
    let logs = "";
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(electron, [path.join(temporary, "main.cjs"), "--disable-gpu"], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", chunk => { logs += String(chunk).slice(0, 3000); });
      child.stderr.on("data", chunk => { logs += String(chunk).slice(0, 3000); });
      const timeout = setTimeout(() => { child.kill(); reject(new Error("Speech tools DOM test timed out")); }, 20_000);
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("exit", result => { clearTimeout(timeout); resolve(result); });
    });
    if (!existsSync(resultPath)) throw new Error(`Electron DOM test exited ${code} without a result: ${logs.slice(-5000)}`);
    const result = JSON.parse(await readFile(resultPath, "utf8"));
    expect(result.error, JSON.stringify(result)).toBeUndefined();
    expect(code).toBe(0);
    expect(result.empty).toEqual([]);
    expect(result.terms).toEqual(["VOICESUBSEP", "KAS"]);
    expect(result.invalidBlocked).toBe(true);
    expect(result.invalidPrepareBlocked).toBe(true);
    expect(result.projectVocabulary).toEqual([]);
    expect(result.savedReset).toBe("Saved term");
    expect(result.narrowOverlap).toEqual({ overflow: false, footerVisible: true });
    expect(result.narrowVoice).toEqual({ overflow: false, footerVisible: true });
    expect(result.overlapRunReachable).toBe(true);
    expect(result.batchVoice).toBe("speaker-1");
    expect(result.timing).toEqual(["","speaker-2"]);
    expect(result.timingResult).toEqual(["speaker-1","speaker-2"]);
    expect(result.completed).toBe(true);
    expect(result.comparisonVisible).toBe(true);
    expect(result.reopened).toEqual(["mossformer2",false,4]);
    expect(result.keys).toEqual([false,false,false,false,false]);
    expect(result.audioControls).toHaveLength(3);
    expect(result.audioControls.every((px:number)=>px>=54)).toBe(true);
    expect(result.auditionButtons).toEqual(['0','1','2']);
    expect(result.audioKeys).toEqual([true,true,true]);
    expect(result.appliedByKey).toBe(true);
    expect(result.guide).toBe(true);
    expect(result.suggested).toEqual(["reference-b",1]);
    expect(result.defaultModel).toBe("sepformer");
    expect(result.models).toEqual(["sepformer","sepformer","mossformer2","mossformer2"]);
    expect(result.retainedAfterListen).toBe(true);
    expect(result.nextPrepared).toEqual(['ready',[7,9.2],3]);
    expect(result.guided).toEqual([7,9.6,2,1,"speaker-2",3]);
    expect(result.guidedLayout).toEqual({overflow:false,footerVisible:true});
    expect(result.guidedResult).toEqual([["added","checked"],"목소리를 비교할 미배정 구간","speaker-2",false]);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
    const resolved = path.resolve(temporary);
    if (!resolved.startsWith(`${scratchRoot}${path.sep}`)) throw new Error("DOM test scratch path escaped its workspace");
    // Windows may keep Chromium's dictionary open briefly after the test exits.
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 35_000);
