import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Pause, Play } from "lucide-react";
import { Dialog } from "./Dialog";
import type { MediaSource } from "../mediaSource";
import { useI18n } from "../i18n";
import { exportSrt, exportNotesCsv, safeFilename, formatTime, type Project } from "../domain";
import { download } from "../api";
import { exportEdl,exportPremiereXml } from "../editDecision";
import { comparePosition, outputRanges } from "../render";
import { exportAss } from "../subtitle-export";
import { useRenderJob, type BurnMode } from "./useRenderJob";
import type { RenderSettings } from "../renderSetup";
import "./render-dialog.css";

const presets = [
  ["source","원본 크기"],["720p","1280 × 720"],["1080p","1920 × 1080"],
  ["2160p","3840 × 2160"],["vertical","1080 × 1920 · Shorts"],
] as const;
const effects = [["off","넣지 않음"],["normal","일반 자막"],["words","단어 강조"],["karaoke","순차 강조"],["pop","단어 팝업"]] as const;
const statusNames={queued:"렌더 대기 중",running:"렌더링 중",completed:"렌더 완료",failed:"렌더 실패",cancelled:"렌더 취소"};

function PlaybackBar({player}:{player:React.RefObject<HTMLVideoElement|null>}){
  const {t}=useI18n();
  const [clock,setClock]=useState({time:0,duration:0,playing:false});
  useEffect(()=>{
    const v=player.current;
    if(!v)return;
    const update=()=>setClock({time:v.currentTime,duration:Number.isFinite(v.duration)?v.duration:0,playing:!v.paused});
    const events=["loadedmetadata","durationchange","timeupdate","play","pause","seeked"];
    update();
    events.forEach(event=>v.addEventListener(event,update));
    return ()=>events.forEach(event=>v.removeEventListener(event,update));
  },[player]);
  return <div className="render-scrub">
    <button aria-label={t(clock.playing?"일시 정지":"재생")} onClick={()=>{
      const v=player.current;
      if(v?.paused)void v.play().catch(()=>{});else v?.pause();
    }}>{clock.playing?<Pause size={14}/>:<Play size={14}/>}</button>
    <input aria-label={t("재생 위치")} type="range" min={0} max={clock.duration} step="0.001"
      value={Math.min(clock.time,clock.duration)} onChange={e=>{
        if(player.current)player.current.currentTime=Number(e.target.value);
        setClock({...clock,time:Number(e.target.value)});
      }}/>
    <span>{formatTime(clock.time)} / {formatTime(clock.duration)}</span>
  </div>;
}

type Props = { project:Project; file:MediaSource|null; onClose:()=>void; resumeId?:string;resumeMix?:boolean;
  playhead?:number; onReview?:(id:string)=>void };
export function RenderDialog({project,file,onClose,resumeId,resumeMix=false,playhead=0,onReview}:Props) {
  const {t}=useI18n();
  const workflow=useRenderJob(project,file,resumeId,playhead,resumeMix);
  const {snapshot,media,settings,check,change,burn,derived,output,job,result,starting,running,loading,error,repair}=workflow;
  const [showSource,setShowSource]=useState(false);
  const player=useRef<HTMLVideoElement>(null);
  const switchTime=useRef<number|null>(null);
  const stopAt=useRef<number|null>(null);
  const video=settings.format==="mp4";
  const availableModel=check?.availableVocalModels?.[0]??settings.vocalModel;
  const original=!result || (showSource && !!media);
  const displayUrl=original ? media?.url : result.url;
  const dims=result??check;
  const hasCuts=!!snapshot?.cuts?.length;
  const focus=hasCuts&&settings.edited ? settings.focus : playhead;
  const isTrial=settings.trial && !resumeId;
  const locked=running || !!result;
  const issues=derived?.issues??[];
  const timeAdjusted=!!issues.length&&!!derived?.matched&&repair;
  useEffect(()=>{stopAt.current=null;setShowSource(false);},[result]);
  function compare(toOriginal:boolean){
    if(!result||original===toOriginal)return;
    const v=player.current;
    v?.pause();
    stopAt.current=null;
    switchTime.current=comparePosition(v?.currentTime??0,result.keepRanges,toOriginal);
    setShowSource(toOriginal);
  }
  function audition(){
    const v=player.current;
    if(!v)return;
    const join=original ? focus : comparePosition(focus,result!.keepRanges,false);
    const end=original&&settings.edited?snapshot?.cuts?.find(c=>c.start===focus)?.end:undefined;
    v.currentTime=Math.max(0,join-1.5);
    stopAt.current=(end??join)+1.5;
    void v.play().catch(()=>workflow.report(t("재생할 수 없습니다. 시험 출력을 확인하세요.")));
  }
  function sidecar(kind:"srt"|"csv"|"ass"|"words"|"plain"){
    if(!derived||!snapshot)return;
    const name=safeFilename(snapshot.name)+(isTrial?"-trial":"-edited");
    try {
      if(kind==="csv")download(name+"-notes.csv",exportNotesCsv(derived.project),"text/csv;charset=utf-8");
      else if(output){
        if(kind==="srt"||kind==="plain")download(name+(kind==="plain"?"-dialogue.srt":".srt"),exportSrt(output,undefined,kind==="srt"),"application/x-subrip;charset=utf-8");
        else download(name+(kind==="words"?"-words":"")+".ass",exportAss(output,false,{
          edited:true,width:dims?.width,height:dims?.height,effect:kind==="ass"?"normal":burn==="pop"||burn==="karaoke"?burn:"words"}));
      }
    }catch(e){workflow.report((e as Error).message);}
  }
  function cutList(kind:"xml"|"edl"){
    if (!snapshot||!media?.frameRate)return;
    try {
      const ranges=outputRanges(snapshot,settings.edited);
      const contents=(kind==="edl"?exportEdl:exportPremiereXml)(snapshot,ranges,media.frameRate);
      download(safeFilename(snapshot.name)+"."+kind,contents,kind==="edl"?"text/plain;charset=utf-8":"application/xml;charset=utf-8");
    } catch(e){ workflow.report((e as Error).message); }
  }
  const info=job?.status && t(statusNames[job.status]);
  return <Dialog title={t("편집본 내보내기")} onClose={onClose} closeDisabled={starting}>
    <div className="render-studio">
      <section className="render-review">
        <div className="render-line">
          <strong>{t(original?"원본 미리보기":isTrial?"시험 출력":"편집본 미리보기")}</strong>
          {result&&media&&<div className="render-switch">
            <button aria-pressed={original} onClick={()=>compare(true)}>{t("원본")}</button>
            <button aria-pressed={!original} onClick={()=>compare(false)}>{t("편집본")}</button>
          </div>}
        </div>
        {displayUrl&&<video key={displayUrl} ref={player} src={displayUrl} preload="metadata" playsInline
          onClick={e=>{const v=e.currentTarget;if(v.paused)void v.play().catch(()=>workflow.report(t("재생할 수 없습니다. 시험 출력을 확인하세요.")));else v.pause();}}
          className={original&&!media?.hasVideo||!original&&!result?.frameRate?"render-sound":""}
          onLoadedMetadata={e=>{
            const target=switchTime.current;
            switchTime.current=null;
            if(target!==null)e.currentTarget.currentTime=target;
            else if(original&&focus>0)e.currentTarget.currentTime=Math.max(0,focus-1.5);
          }}
          onPause={()=>{stopAt.current=null;}}
          onTimeUpdate={e=>{if(stopAt.current!==null&&e.currentTarget.currentTime>=stopAt.current){e.currentTarget.pause();stopAt.current=null;}}}/>}
        {displayUrl&&<PlaybackBar key={"play-"+displayUrl} player={player}/>}
        {!file&&!resumeId&&<p role="alert">{t("먼저 원본 미디어를 다시 연결하세요.")}</p>}
        {loading&&<p role="status">{t("로컬 미디어 준비 중…")}</p>}
        {media&&<div className="render-line">
          {hasCuts&&settings.edited&&<select aria-label={t("컷 경계")} value={focus} disabled={locked}
            onChange={e=>change({focus:Number(e.target.value)})}>
            {snapshot?.cuts?.map((c,i)=><option key={c.id} value={c.start}>{i+1} · {formatTime(c.start)} – {formatTime(c.end)}</option>)}
          </select>}
          <button onClick={audition}><Play size={14}/>{t("앞뒤 듣기")}</button>
        </div>}
        {original&&media&&<p className="muted">{t("원본은 기본 음성으로 재생됩니다. 자막과 오디오 설정은 시험 출력에서 확인하세요.")}</p>}
        {check&&!result&&<p className="render-stats">{formatTime(snapshot!.duration)} → {formatTime(check.duration)}
          {check.width&&check.height ? " · "+check.width+" × "+check.height : ""}{check.frameRate?" · "+Number(check.frameRate.toFixed(3))+" fps":""}
          {Number.isFinite(check.estimatedBytes)&&<><br/>{t("예상 필요 공간 {size} GB",{size:(check.estimatedBytes/1e9).toFixed(2)})}</>}
        </p>}
        {derived&&<div className={`render-check${issues.length&&!timeAdjusted?" warn":""}`}>
          <div className="render-line">
            {issues.length&&!timeAdjusted?<AlertTriangle size={17}/>:<CheckCircle2 size={17}/>}
            <strong>{timeAdjusted?t("출력용 자막 경계 보정 완료"):issues.length?t("컷 경계 검토 {count}개",{count:issues.length}):t("자막 경계 검사 통과")}</strong>
          </div>
          {!!issues.length&&<>
            {!timeAdjusted&&!derived.matched&&<p>{t("컷 경계에 걸린 자막을 먼저 수정하세요.")}</p>}
            {!timeAdjusted&&<div className="render-issues">{issues.slice(0,8).map(i=>{
              const c=snapshot?.captions.find(c=>c.id===i.captionId);
              return c&&<button key={c.id} disabled={!!resumeId||running||!onReview} onClick={()=>onReview?.(c.id)}>
                {formatTime(c.start)} · {c.text.slice(0,42)}</button>;
            })}</div>}
            {derived.matched&&<label><input type="checkbox" checked={repair} disabled={running||!!result&&burn!=="off"}
              onChange={e=>workflow.setRepair(e.target.checked)}/>{t("출력 프레임에 맞춰 자막만 보정")}</label>}
            {derived.matched&&<p>{t("단어 선택을 유지합니다. 음성 경계는 프레임 반올림만큼 다를 수 있습니다.")}</p>}
          </>}
          {!!derived.omittedNoteIds.length&&<p>{t("삭제 구간의 메모 {count}개가 편집본에서 제외됩니다.",{count:derived.omittedNoteIds.length})}</p>}
        </div>}
        {derived&&<div className="render-sidecars">
          <strong>{t(isTrial?"시험 구간 자막":"출력 시간 자막")}</strong>
          <div>
            <button disabled={!output?.captions.length} onClick={()=>sidecar("srt")}>{t("편집본 SRT 저장")}</button>
            <button disabled={!output?.captions.length} onClick={()=>sidecar("plain")}>{t("편집본 대사만 SRT")}</button>
            <button disabled={!output?.captions.length} onClick={()=>sidecar("ass")}>ASS</button>
            <button disabled={!output?.captions.length} onClick={()=>sidecar("words")}>{t("단어 강조 ASS")}</button>
            <button disabled={!derived.project.notes.length} onClick={()=>sidecar("csv")}>{t("편집본 메모 CSV 저장")}</button>
            {video&&media?.hasVideo&&!!media.frameRate&&!isTrial&&<>
              <button onClick={()=>cutList("edl")}>{t("컷 목록 EDL")}</button>
              <button onClick={()=>cutList("xml")}>{t("컷 목록 XML")}</button>
            </>}
          </div>
          {video&&media?.hasVideo&&!!media.frameRate&&!isTrial&&<p className="muted">{t("EDL·XML은 원본을 다시 연결해야 합니다. 시작 타임코드는 0으로 가정합니다.")}</p>}
        </div>}
      </section>
      <section className="render-options">
        {!resumeId&&<fieldset disabled={locked||!media||loading}>
          <legend>{t("출력 설정")}</legend>
          {hasCuts&&<label className="check-option"><input type="checkbox" checked={settings.edited}
            onChange={e=>change({edited:e.target.checked})}/>{t("제외 구간 적용")}</label>}
          <label>{t("파일 형식")}<select value={settings.format} onChange={e=>change({format:e.target.value as RenderSettings["format"]})}>
            {media?.hasVideo&&<option value="mp4">MP4 · H.264</option>}
            <option value="wav">WAV</option><option value="mp3">MP3</option><option value="m4a">M4A</option>
          </select></label>
          {video&&<>
            <label>{t("화면 크기")}<select value={settings.resolution} onChange={e=>change({resolution:e.target.value as RenderSettings["resolution"]})}>
              {presets.map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>
            {settings.resolution!=="source"&&<p className="muted">{t("원본 비율을 유지하고 빈 공간은 검게 채웁니다.")}</p>}
            <label>{t("출력 프레임률")}<select value={settings.frameRate} onChange={e=>change({frameRate:e.target.value as RenderSettings["frameRate"]})}>
              <option value="original">{t("원본 프레임률")}{media?.frameRate ? " ("+Number(media.frameRate.toFixed(3))+" fps)" : ""}</option>
              <option value="30">30 fps</option><option value="60">60 fps</option>
            </select></label>
            <p className="muted">{t("원본 프레임률도 일정한 프레임률로 변환합니다. 가변 프레임 간격은 보존하지 않습니다.")}</p>
            <label>{t("영상 인코더")}<select value={settings.encoder} onChange={e=>change({encoder:e.target.value as RenderSettings["encoder"]})}>
              <option value="cpu">CPU · H.264</option><option value="auto">{t("GPU 자동 · 실패 시 CPU")}</option>
            </select></label>
            <label>{t("영상에 자막 넣기")}<select value={burn} onChange={e=>workflow.changeBurn(e.target.value as BurnMode)}>
              {effects.map(([mode,label])=><option key={mode} value={mode} disabled={mode!=="off"&&(!snapshot?.captions.length||check?.canBurnSubtitles===false)}>{t(label)}</option>)}
            </select></label>
            {burn!=="off"&&<p className="muted">{t("영상에 입힌 자막은 끌 수 없습니다.")} {burn!=="normal"&&t("단어 강조는 시간이 일치하는 자막에만 적용됩니다.")}</p>}
            {check?.canBurnSubtitles===false&&<p>{t("FFmpeg 자막 필터가 필요합니다.")}</p>}
            {!!output&&!output.captions.length&&burn!=="off"&&<p role="alert">{t("이 구간에는 표시할 자막이 없습니다.")}</p>}
          </>}
          <label>{t("오디오 트랙")}<select value={settings.track} onChange={e=>change({track:e.target.value==="mix"?"mix":Number(e.target.value),vocalModel:null})}>
            {media?.audioTracks.map(s=><option key={s.index} value={s.index}>{s.label}</option>)}
            {!!snapshot?.audioMix?.tracks.length&&<option value="mix">{t("저장한 오디오 믹스")}</option>}
          </select></label>
          {settings.track!=="mix"&&availableModel&&<label className="check-option">
            <input type="checkbox" checked={!!settings.vocalModel} onChange={e=>change({vocalModel:e.target.checked?availableModel:null})}/>
            {t("로컬 보컬 강화 · Demucs")}
          </label>}
          {settings.vocalModel&&<p className="muted">{t("시험 출력도 원본 트랙 전체에서 목소리를 분리합니다.")}</p>}
          <label className="check-option"><input type="checkbox" checked={settings.normalizeAudio} onChange={e=>change({normalizeAudio:e.target.checked})}/>{t("음량 정규화")} · −16 LUFS</label>
          {settings.edited&&hasCuts&&<label className="check-option"><input type="checkbox" checked={!!settings.cutFadeMs}
            onChange={e=>change({cutFadeMs:e.target.checked?8:0})}/>{t("컷 경계 페이드")} · 8 ms</label>}
          <label className="check-option trial-option"><input type="checkbox" checked={isTrial}
            onChange={e=>change({trial:e.target.checked})}/>{t("시험 출력 · 최대 10초")}</label>
        </fieldset>}
        {job&&<div role="status"><progress value={job.progress} max={1}/><span>{info} · {Math.round(job.progress*100)}%</span></div>}
        {running&&<p className="info-box">{t(settings.track==="mix"?"창을 닫아도 믹싱은 계속됩니다. 믹서 작업 이력에서 다시 열 수 있습니다.":"창을 닫아도 작업은 계속됩니다. 작업 이력에서 다시 열 수 있습니다.")}</p>}
        {error&&<p className="inline-error" role="alert">{error}</p>}
        {media&&!check&&!error&&!result&&!loading&&<p role="status">{t("출력 조건 확인 중")}</p>}
        {result&&<>
          <a className="button primary render-save" href={result.url} download={result.filename}><Download size={16}/>{t(isTrial?"시험 출력 저장":"편집한 미디어 저장")}</a>
          <p>{formatTime(result.duration)} {result.encoder && " · "+result.encoder}</p>
          {!!result.warnings.length&&<details><summary>{t("출력 안내")}</summary>
            {result.warnings.map((w,i)=><p key={i} className="muted">{w}</p>)}</details>}
        </>}
        <div className="dialog-actions">
          {running&&job&&<button onClick={workflow.cancel}>{t("작업 취소")}</button>}
          {!running&&error&&!resumeId&&!check&&file&&<button onClick={workflow.retry}>{t("다시 시도")}</button>}
          <button onClick={onClose} disabled={starting}>{t("닫기")}</button>
          {!resumeId&&(result?<button className="primary" onClick={()=>change({trial:false})}>{t(isTrial?"전체 출력 설정":"설정 변경")}</button>
            : <button className="primary" disabled={!workflow.canStart} onClick={()=>{player.current?.pause();void workflow.start();}}>{t(isTrial?"시험 출력":"편집본 만들기")}</button>)}
        </div>
      </section>
    </div>
  </Dialog>;
}
