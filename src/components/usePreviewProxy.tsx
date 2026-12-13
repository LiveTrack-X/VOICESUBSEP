import { useEffect, useRef, useState } from "react";
import { mediaMetadata, request, uploadMedia } from "../api";
import type { MediaSource } from "../mediaSource";
import type { Project } from "../domain";
import type { RenderJob } from "../render";
import { initialSettings, renderRequest } from "../renderSetup";
import { useI18n } from "../i18n";

type Task = { cancelled:boolean; id?:string; timer?:number };
function stop(task:Task|null) {
  if (!task) return;
  task.cancelled=true;
  clearTimeout(task.timer);
  if (task.id) void request("/api/renders/"+task.id,{method:"DELETE"}).catch(()=>{});
}

/** A proxy is a session-local playback URL. It never replaces the source
 * File that owns the project identity, waveform, transcription or export. */
export function usePreviewProxy(file:MediaSource|null, project:Project, beforeSwitch:()=>void){
  const {t}=useI18n();
  const pending=useRef<Task|null>(null);
  const [ready,setReady]=useState<{file:MediaSource;url:string;enabled:boolean}|null>(null);
  const [progress,setProgress]=useState<number|null>(null);
  const [error,setError]=useState("");
  const available=file && ready?.file===file ? ready : null;
  useEffect(()=>{
    setReady(null);setProgress(null);setError("");
    return ()=>{stop(pending.current);pending.current=null;};
  },[file]);
  function cancel(){
    stop(pending.current);pending.current=null;setProgress(null);
  }
  async function create(){
    if (!file||pending.current) return;
    const task:Task={cancelled:false};
    pending.current=task;
    setError("");setProgress(0);
    function fail(reason:unknown){
      if(task.cancelled)return;
      cancel();
      setError(reason instanceof Error?reason.message:"렌더 실패");
    }
    try {
      const info=await uploadMedia(file);
      if(task.cancelled)return;
      const plan=renderRequest(project,info,{...initialSettings,edited:false,encoder:"auto",resolution:"720p",
        track:info.audioTracks[0]!.index});
      const {id}=await request<{id:string}>(plan.url,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...plan.body,previewProxy:true,projectName:("720p · "+project.name).slice(0,200)})});
      task.id=id;
      if(task.cancelled){stop(task);return;}
      const poll=async()=>{
        const job=await request<RenderJob>("/api/renders/"+id);
        if(task.cancelled)return;
        if(job.status==="running"||job.status==="queued"){
          setProgress(job.progress);
          task.timer=window.setTimeout(()=>void poll().catch(fail),1000);
          return;
        }
        if(job.status!=="completed"||!job.result)throw new Error(job.error||"렌더 실패");
        if(Math.abs(job.result.duration-info.duration)>1/(info.frameRate||25)+.002)
          throw new Error("원본 길이가 프로젝트와 다릅니다. 같은 원본 파일을 연결하세요.");
        pending.current=null;setProgress(null);
        setReady({file,url:job.result.url,enabled:false});
      };
      await poll();
    }catch(e){fail(e);}
  }
  const info=file&&mediaMetadata(file);
  const controls=info?.hasVideo&&!!info.audioTracks.length&&<div className="preview-proxy">
    {progress!==null ? <div role="status">
      {t("미리보기용 영상 준비 중")} · {Math.round(progress*100)}%
      <button onClick={cancel}>{t("작업 취소")}</button>
    </div> : available ?
      <button onClick={()=>{beforeSwitch();setReady({...available,enabled:!available.enabled});}}>
        {t(available.enabled?"원본으로 보기":"미리보기용 영상 사용")} · 720p
      </button> : <button onClick={()=>void create()}>{t("미리보기용 영상 만들기")} · 720p</button>}
    {error&&<p role="alert">{t(error)}</p>}
  </div>;
  return {controls,url:available?.enabled?available.url:null};
}
