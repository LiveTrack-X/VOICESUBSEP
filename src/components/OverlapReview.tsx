import { Pause, Play } from "lucide-react";
import { useMemo, useRef, useState, type RefObject } from "react";
import { formatTime, type Project } from "../domain";
import { useI18n } from "../i18n";
import { chooseFresh, firstOverlap, type CandidateIssue, type CandidateRow, type OverlapQueue, type ReviewStatus } from "../overlapReview";
import type { OverlapResult, OverlapSelection } from "../speechTools";

export function OverlapNavigator({ project, queue, index, busy, track, move, listen, canListen, preview, finish }: {
  project: Project; queue: OverlapQueue; index: number; busy: boolean; track: number;
  move: (index:number)=>void; listen: ()=>void; canListen:boolean; preview: string | null;
  finish: (status:ReviewStatus | undefined)=>void;
}) {
  const {t}=useI18n();
  const {ranges}=queue;
  const current=ranges[index];
  const [showAll,setShowAll]=useState(false);
  const [page,setPage]=useState(0);
  const count=ranges.length;
  const remaining=ranges.filter(r=>!r.status).length;
  const later=ranges.filter(r=>r.status==="deferred").length;
  const mismatch=queue.audioTrack!==null && track!==queue.audioTrack;
  const names=(ids:string[])=>ids.map(id=>project.speakers.find(s=>s.id===id)?.name).filter(Boolean).join(" · ");
  const status=(value?:ReviewStatus)=>value==="added" ? t("후보 추가됨") : value==="checked" ? t("확인 완료") :
    value==="deferred" ? t("보류") : t("검수 대기");
  const nearby=useMemo(()=>current ? project.captions.filter(c=>c.start<current.end && c.end>current.start) : [],[project.captions,current]);
  const size=8;
  return <section className="overlap-review-nav" aria-label={t("겹침 검수")}>
    <div className="overlap-nav-row">
      <button disabled={busy} aria-expanded={showAll} onClick={()=>{setPage(Math.max(0,Math.floor(index/size)));setShowAll(!showAll);}}>
        {t("겹침 목록")} · {count}</button>
      <span className="muted" role="status">{t("남은 {pending}개 · 보류 {later}개",{pending:remaining,later})}</span>
      <button disabled={busy || !later} onClick={()=>move(ranges.findIndex(x=>x.status==="deferred"))}>{t("보류 보기")}</button>
      <button disabled={busy} onClick={()=>move(current ? -1 : firstOverlap(queue))}>
        {current ? t("직접 구간 지정") : t("목록으로 돌아가기")}</button>
    </div>
    {!remaining && !later && <p className="overlap-complete info-box" role="status">{t("겹침 검수를 마쳤습니다. 추가한 자막은 검수 필요 목록에서 확인하세요.")}</p>}
    {showAll && <div className="overlap-list">
      {ranges.slice(page*size,(page+1)*size).map((r,i)=>{
        const at=page*size+i;
        return <button key={at} disabled={busy} aria-current={at===index ? "step" : undefined} onClick={()=>{move(at);setShowAll(false);}}>
          <span>{at+1} · {formatTime(r.start)}–{formatTime(r.end)}</span>
          <span>{names(r.speakerIds)}</span><small>{status(r.status)}</small>
        </button>;
      })}
      {count>size && <div className="overlap-nav-row">
        <button disabled={page===0} onClick={()=>setPage(page-1)}>{t("이전")}</button>
        {page+1} / {Math.ceil(count/size)}
        <button disabled={(page+1)*size>=count} onClick={()=>setPage(page+1)}>{t("다음")}</button>
      </div>}
    </div>}
    {current && <>
      <div className="overlap-nav-row">
        <button disabled={busy || index<=0} onClick={()=>move(index-1)}>{t("이전")}</button>
        <strong aria-live="polite">{index+1} / {count} · {formatTime(current.start)}–{formatTime(current.end)}</strong>
        <button disabled={busy || index+1>=count} onClick={()=>move(index+1)}>{t("다음")}</button>
        <span className="overlap-tag">{status(current.status)}</span>
        {current.status && <button disabled={busy} onClick={()=>finish(undefined)}>{t("다시 검수")}</button>}
      </div>
      {queue.legacy && <p className="muted">{t("이전 프로젝트의 겹침 자막으로 추정한 구간입니다. 원본 트랙을 확인하세요.")}</p>}
      {current.speakerIds.length>0 && <p className="muted">{t("검출 인물")} · {names(current.speakerIds)}</p>}
      {mismatch && <p className="info-box">{t("검출에 사용한 오디오 트랙 #{track}을 선택하세요.",{track:queue.audioTrack!})}</p>}
      {current.speakerIds.length>2 && <p className="info-box">{t("3명 이상이 겹쳤습니다. 원음으로 확인하세요.")}</p>}
      <div className="overlap-original">
        <button aria-keyshortcuts="0" disabled={busy || !canListen || mismatch} onClick={listen}>{t("원음 듣기")}</button>
        <div>{nearby.length ? nearby.map(c=><p key={c.id}>{c.speakerId && <b>{names([c.speakerId])} · </b>}{c.text}</p>) : t("이 구간에는 기존 자막이 없습니다.")}</div>
      </div>
      {preview && <audio data-audition="0" src={preview} controls autoPlay aria-label={t("선택 트랙 원음")}/>}
    </>}
  </section>;
}

const reasons:Record<CandidateIssue,string>={
  existing:"기존 자막과 중복", similar:"기존 자막과 유사", pair:"두 음성에서 반복",
  context:"검출 구간 밖", uncertain:"음성 확인 필요",
};
type Choices=Record<string,OverlapSelection>;

export function toggleAudition(player: HTMLAudioElement) {
  if (!player.paused) {
    player.pause();
    return;
  }
  player.currentTime = 0;
  void player.play().catch(() => player.focus());
}

function Audition({ number, label, url, audioRef }: {
  number: number;
  label: string;
  url: string;
  audioRef?: RefObject<HTMLAudioElement | null>;
}) {
  const { t } = useI18n();
  const local = useRef<HTMLAudioElement>(null);
  const ref = audioRef ?? local;
  const [playing, setPlaying] = useState(false);
  const title = label + " · " + t("재생 / 일시 정지");
  return <div className="overlap-audition">
    <button className="overlap-listen" type="button" title={title} aria-label={title}
      aria-pressed={playing} aria-keyshortcuts={String(number)}
      onClick={() => { if (ref.current) toggleAudition(ref.current); }}>
      {playing ? <Pause size={14} aria-hidden/> : <Play size={14} aria-hidden/>}{number}
    </button>
    <audio ref={ref} data-audition={number} src={url} controls preload="metadata" aria-label={label}
      onPlay={event => {
        const current = event.currentTarget;
        // A second shortcut can arrive before React has committed the first play event.
        if (current.paused) return;
        current.closest(".overlap-comparison")?.querySelectorAll("audio").forEach(other => {
          if (other !== current) other.pause();
        });
        setPlaying(true);
      }}
      onPause={event => setPlaying(!event.currentTarget.paused)}/>
  </div>;
}

export function OverlapComparison({project, result, rows, choices, setChoices, originalRef, detected, timing}: {
  timing?:[string,string];
  detected?:string[]; originalRef: RefObject<HTMLAudioElement|null>; project:Project; result:OverlapResult; rows:CandidateRow[]; choices:Choices; setChoices:(next:Choices)=>void;
}) {
  const {t}=useI18n();
  const fresh=chooseFresh(rows,choices);
  const available=Object.entries(choices).filter(([,pick])=>!pick.speakerId);
  return <section className="speech-tools-result overlap-comparison" aria-label={t("복원 결과 비교")}>
    <small className="muted overlap-key-help">{t("0 원음 · 1, 2 분리 음성 · Ctrl+Enter 선택한 대사 추가")}</small>
    <div className="overlap-nav-row">
      <strong>{t("선택 트랙 원음")}</strong>
      <Audition number={0} url={result.originalUrl} audioRef={originalRef} label={t("선택 트랙 원음")}/>
      <button disabled={!Object.keys(fresh).length} onClick={()=>setChoices(fresh)}>{t("새 대사만 선택")}</button>
      <button disabled={!Object.keys(choices).length} onClick={()=>setChoices({})}>{t("선택 해제")}</button>
    </div>
    {timing && <div className="overlap-nav-row">
      <button className="overlap-from-timing" disabled={!available.length} onClick={()=>{
        const next={...choices};
        for (const [key,pick] of available) next[key]={...pick,speakerId:timing[pick.streamIndex]};
        setChoices(next);
      }}>{t("앞뒤 발화로 미배정 채우기")}</button>
      <small className="muted">{t("앞뒤에 홀로 말한 시간으로 추정했습니다. 음성을 듣고 확인하세요.")}</small>
    </div>}
    <div className="speech-tools-grid">{result.streams.map(stream=>{
      const candidates=rows.filter(r=>r.streamIndex===stream.index);
      const proposed=project.speakers.find(s=>s.id===candidates[0]?.speakerId);
      const timed=timing && project.speakers.find(s=>s.id===timing[stream.index]);
      const chosen=candidates.filter(c=>choices[c.key]);
      const reason=stream.voiceMatch?.reason;
      const shortlist=project.speakers.filter(s=>detected?.includes(s.id));
      function assignStream(id:string) {
        const next={...choices};
        for (const row of chosen) next[row.key]={...choices[row.key],speakerId:id};
        setChoices(next);
      }
      return <section key={stream.index} className="speech-tools-card">
        <h4>{t("분리 음성 {number}",{number:stream.index+1})}
          {proposed && <span className="overlap-tag">{t("목소리 후보")} · {proposed.name}</span>}
          {!proposed && timed && <span className="overlap-tag">{t("발화 시각 후보")} · {timed.name}</span>}</h4>
        <Audition number={stream.index+1} url={stream.audioUrl} label={t("분리 음성 {number}",{number:stream.index+1})}/>
        {!!reason && !proposed && <small className="muted">
          {reason==="collision" ? t("두 음성이 같은 인물과 유사해 추천을 보류했습니다.") :
           reason==="insufficient_speech" ? t("비교할 발화가 짧거나 불분명합니다.") :
           t("목소리 비교 결과가 불확실합니다.")}
        </small>}
        {!!shortlist.length && !!candidates.length && <div className="overlap-speaker-buttons" role="group"
          aria-label={t("선택한 대사의 인물 지정")}>
          <small>{t("선택한 대사의 인물 지정")}</small>
          {shortlist.map(s=><button key={s.id} disabled={!chosen.length}
            aria-pressed={!!chosen.length && chosen.every(c=>choices[c.key].speakerId===s.id)}
            onClick={()=>assignStream(s.id)}>{s.name}</button>)}
        </div>}
        {!candidates.length && <p className="muted">{t("인식된 대사가 없습니다.")}</p>}
        <div className="speech-tools-recovered">{candidates.map(({key,caption,issue,streamIndex,speakerId})=>{
          const choice=choices[key];
          const change=(speakerId:string|null)=>setChoices({...choices,[key]:{streamIndex,captionId:caption.id,speakerId}});
          return <div key={key} className="speech-tools-recovered-row">
            <input type="checkbox" checked={!!choice} disabled={issue==="context"}
              aria-label={t("복원 자막 선택")+" · "+formatTime(caption.start)+" · "+caption.text}
              onChange={event=>{
                if (event.target.checked) change(speakerId);
                else { const next={...choices}; delete next[key];setChoices(next); }
              }}/>
            <div>
              {issue && <small className="overlap-issue">{t(reasons[issue])}</small>}
              <p className="speech-tools-caption">{formatTime(caption.start)}–{formatTime(caption.end)}<br/>{caption.text}</p>
              <label>{t("인물")}<select value={choice ? choice.speakerId ?? "" : speakerId ?? ""} disabled={!choice}
                onChange={event=>change(event.target.value || null)}>
                <option value="">{t("미배정으로 유지")}</option>
                {project.speakers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>
            </div>
          </div>;
        })}</div>
      </section>;
    })}</div>
    <p className="muted">{t("목소리 후보는 추정입니다. 원음을 듣고 선택한 대사만 추가하세요. 기존 자막은 유지됩니다.")}</p>
    {!!result.warnings.length && <details><summary>{t("복원 주의사항")}</summary>
      <ul className="muted">{result.warnings.map((warning,i)=><li key={i}>{t(warning)}</li>)}</ul></details>}
  </section>;
}
