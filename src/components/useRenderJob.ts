import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError,request,uploadMedia,type MediaInfo } from "../api";
import { parseProject,type Project } from "../domain";
import { useI18n } from "../i18n";
import type { MediaSource } from "../mediaSource";
import type { RenderJob, RenderCheck, SourceRange } from "../render";
import { burnText,initialSettings,prepareSidecars,renderRequest,type RenderSettings } from "../renderSetup";
import type { AssEffect } from "../subtitle-export";

type Submission=ReturnType<typeof renderRequest>;
type OutputJob=RenderJob & {request?:{keepRanges?:SourceRange[];format?:string;frameRate?:string}};
type Verified={submission:Submission; check:RenderCheck};
export type BurnMode=AssEffect|"off";

export function useRenderJob(project:Project,file:MediaSource|null,resumeId?:string,playhead=0,resumeMix=false){
  const {t}=useI18n();
  const [snapshot,setSnapshot]=useState<Project|null>(()=>resumeId?null:structuredClone(project));
  const [settings,setSettings]=useState<RenderSettings>(()=>({...initialSettings,track:resumeMix?"mix":0,focus:project.cuts?.[0]?.start??playhead}));
  const [media,setMedia]=useState<MediaInfo|null>(null);
  const [job,setJob]=useState<OutputJob|null>(null);
  const [loading,setLoading]=useState(!!(file||resumeId));
  const [starting,setStarting]=useState(false);
  const [error,setError]=useState("");
  const [checkError,setCheckError]=useState("");
  const [verified,setVerified]=useState<Verified|null>(null);
  const [burn,setBurn]=useState<BurnMode>("off");
  const [repair,setRepair]=useState(false);
  const [retry,setRetry]=useState(0);
  const mounted=useRef(false);
  const running=starting||job?.status==="queued"||job?.status==="running";
  const result=job?.status==="completed"?job.result:undefined;
  const base=settings.track==="mix"?"/api/audio-mixes":"/api/renders";
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    let active=true;
    if(!file&&!resumeId)return;
    setLoading(true);
    void (async()=>{
      if(resumeId){
        const url=(resumeMix?"/api/audio-mixes/":"/api/renders/")+resumeId;
        const [data,saved]=await Promise.all([request<OutputJob>(url),request<{project:unknown}>(url+"/snapshot")]);
        if(!active)return;
        setJob(data);
        if(saved.project)setSnapshot(parseProject(JSON.stringify(saved.project)));
        else setError("이전 작업에 자막 스냅샷이 없습니다. 미디어만 저장할 수 있습니다.");
      }else if(file){
        const info=await uploadMedia(file);
        if(!active)return;
        setMedia(info);
        setSettings(s=>({...s,track:info.audioTracks[0]?.index??0,format:info.hasVideo?"mp4":"wav"}));
      }
    })().catch(e=>{if(active)setError((e as Error).message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[file,resumeId,retry,resumeMix]);

  const plan=useMemo(()=>{
    if(!snapshot||!media||resumeId)return {};
    try{return {submission:renderRequest(snapshot,media,settings)};}
    catch(e){return {message:(e as Error).message};}
  },[snapshot,media,resumeId,settings]);
  const {submission}=plan;
  useEffect(()=>{
    if(!submission)return;
    const ctl=new AbortController();
    setVerified(null);setCheckError("");setRepair(false);
    const timer=setTimeout(()=>{
      void request<RenderCheck>(submission.url+"/preflight",{method:"POST",headers:{"Content-Type":"application/json"},
        signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(30000)]),body:JSON.stringify(submission.body)})
        .then(check=>{if(!ctl.signal.aborted)setVerified({submission,check});})
        .catch(e=>{if(!ctl.signal.aborted)setCheckError((e as Error).message);});
    },150);
    return()=>{clearTimeout(timer);ctl.abort();};
  },[submission]);
  const check=verified&&verified.submission===submission?verified.check:null;
  const mapping=useMemo(()=>{
    const actual=result?.keepRanges??check?.keepRanges;
    if(!snapshot||!actual)return {};
    try {
      return {derived:prepareSidecars(snapshot,submission?.keepRanges??result?.requestedKeepRanges??job?.request?.keepRanges,
        actual,result?.frameRate??check?.frameRate)};
    } catch(e){return {message:(e as Error).message};}
  },[snapshot,submission,check,result,job?.request?.keepRanges]);
  const {derived}=mapping;
  const output=derived?.issues.length ? (repair ? derived.matched : null) : derived?.project;
  useEffect(()=>{
    if(!job||!running||starting)return;
    let active=true,timer:number;
    async function poll(){
      try{
        const next=await request<OutputJob>(base+"/"+job!.id);
        if(active){setJob(next);setError("");}
      }catch(e){
        if(active){
          setError((e as Error).message);
          if(e instanceof ApiError && e.status===404)setJob(prev=>prev?{...prev,status:"failed",stage:"interrupted"}:prev);
        }
      }finally{if(active)timer=window.setTimeout(poll,800);}
    }
    timer=window.setTimeout(poll,220);
    return()=>{active=false;clearTimeout(timer);};
  },[job?.id,running,starting,base]);

  const burnMode=settings.format==="mp4"?burn:"off";
  const canStart=!!(check&&snapshot&&submission&&!running&&!loading&&
    (burnMode==="off" || (check.canBurnSubtitles && output?.captions.length)));
  async function start(){
    if(!canStart||!check||!submission||!snapshot)return;
    setStarting(true);setJob(null);setError("");
    try{
      const subtitleAss=burnMode!=="off" && output ? burnText(output,check,burnMode) : undefined;
      const headers:Record<string,string>={"Content-Type":"application/json"};
      if(subtitleAss)headers["X-Render-Subtitles"]="ass";
      const {id}=await request<{id:string}>(submission.url,{method:"POST",headers,
        body:JSON.stringify({...submission.body,projectSnapshot:snapshot,subtitleAss,expectedKeepRanges:check.keepRanges})});
      if(mounted.current)setJob({id,status:"queued",stage:"queued",progress:0});
    }catch(e){if(mounted.current)setError((e as Error).message);}
    finally{if(mounted.current)setStarting(false);}
  }
  async function cancel(){
    if(!job)return;
    try{
      const next=await request<OutputJob>(base+"/"+job.id,{method:"DELETE"});
      if(mounted.current)setJob(current=>current?.id===job.id&&["queued","running"].includes(current.status)?next:current);
    }catch(e){if(mounted.current)setError((e as Error).message);}
  }
  function change(patch:Partial<RenderSettings>){
    if(running||resumeId)return;
    setJob(null);setError("");setSettings(s=>({...s,...patch}));
  }
  return {snapshot,media,loading,starting,running,job,result,settings,burn:burnMode,repair,check,derived,output,
    change,changeBurn:(mode:BurnMode)=>{setBurn(mode);setJob(null);setError("");},
    setRepair,start,cancel,canStart,report:setError,retry:()=>{setError("");setCheckError("");setRetry(n=>n+1);},
    error:t(error||job?.error||plan.message||checkError||mapping.message||"")};
}
