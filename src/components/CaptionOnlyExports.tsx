import { useMemo,useState } from "react";
import { download } from "../api";
import { projectForEditedExport } from "../cuts";
import { exportSrt,safeFilename,formatTime,type Project,type Caption } from "../domain";
import { exportAss } from "../subtitle-export";
import { useI18n } from "../i18n";
import { alignedWords } from "../wordTiming";

/** Never require media access or an encoder for a portable caption project. */
export function CaptionOnlyExports({project,onLocate}:{project:Project;onLocate?:(c:Caption)=>void}){
  const {t}=useI18n();
  const [error,setError]=useState("");
  const edited=useMemo(()=>project.cuts?.length ? projectForEditedExport(project) : null,[project]);
  if(!edited||!project.captions.length)return null;
  const disabled=!!edited.issues.length||!edited.project.captions.length;
  const original=new Map(project.captions.map(c=>[c.id,c]));
  const changed=edited.project.captions.find(c=>original.has(c.id)&&original.get(c.id)?.start!==c.start);
  const issue=original.get(edited.issues[0]?.captionId);
  function save(kind:"srt"|"ass"|"words"|"plain"){
    if(!edited||disabled)return;
    try {
      const base=safeFilename(project.name)+"-edited";
      if(kind==="srt"||kind==="plain")download(base+(kind==="plain"?"-dialogue.srt":".srt"),exportSrt(edited.project,undefined,kind==="srt"),"application/x-subrip;charset=utf-8");
      else download(base+(kind==="words"?"-words.ass":".ass"),exportAss(edited.project,kind==="words",{edited:true}));
      setError("");
    } catch(e){setError(t((e as Error).message));}
  }
  return <div className="export-section">
    <h3>{t("편집본 자막만 저장")} · {t("단어 시간 기준")}</h3>
    <p>{t("원본용 SRT")} {formatTime(project.duration)} → {t("편집본용 SRT")} {formatTime(edited.project.duration)}</p>
    {!disabled && changed && <p>{changed.text.slice(0,42)} · {formatTime(original.get(changed.id)!.start)} → {formatTime(changed.start)}</p>}
    {issue && onLocate && <button onClick={()=>onLocate(issue)}>{t("컷 경계 확인")} · {formatTime(issue.start)} ({edited.issues.length})</button>}
    <div className="export-speakers">
      <button disabled={disabled} onClick={()=>save("srt")}>{t("편집본 SRT 저장")}</button>
      <button disabled={disabled} onClick={()=>save("plain")}>{t("편집본 대사만 SRT")}</button>
      <button disabled={disabled} onClick={()=>save("ass")}>{t("편집본 ASS 저장")}</button>
      <button disabled={disabled||!edited.project.captions.some(c=>alignedWords(c))} onClick={()=>save("words")}>{t("단어 강조 ASS")}</button>
    </div>
    {!!edited.issues.length&&<p role="alert">{t("컷 경계에 걸린 자막을 먼저 수정하세요.")}</p>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
