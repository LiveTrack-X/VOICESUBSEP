import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Play, RefreshCw, Square } from "lucide-react";
import { formatTime, type Project } from "../domain";
import { useI18n } from "../i18n";
import { useCaptionVirtualList } from "../useCaptionVirtualList";
import { protectedTarget, checkSpeakerRecommendation, speakerCauseCounts, speakerCauses, speakerReviewRange,
  SPEAKER_CAUSES, SPEAKER_CAUSE_LABELS, SPEAKER_REVIEW_STALE, type SpeakerCause, type SpeakerReviewSnapshot } from "../speakerReview";
import { Dialog } from "./Dialog";
import "./speaker-review.css";

export function SpeakerReviewDialog({ project, session, mediaAvailable, playing, onListen, onStop, onAssign, onDefer, initialId, onApply, onClose }: {
  initialId?: string | null;
  onDefer?: (snapshot: SpeakerReviewSnapshot, id:string) => Project;
  onAssign?: (snapshot: SpeakerReviewSnapshot, id: string, speakerId: string) => Project;
  project: Project; session: number; mediaAvailable: boolean; playing: boolean;
  onListen: (start: number, end: number, captionId: string) => void; onStop: () => void;
  onApply: (snapshot: SpeakerReviewSnapshot, ids: ReadonlySet<string>) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<SpeakerReviewSnapshot>(() => ({ project, session }));
  const [cause, setCause] = useState<SpeakerCause | "all">("all");
  const [onlyRecommended, setOnlyRecommended] = useState(false);
  const [selected, setSelected] = useState<string | null>(() => project.captions.find(c => c.id === initialId && c.speakerId === null)?.id ?? project.captions.find(c => c.speakerId === null && !c.deferred)?.id ?? null);
  const [focused, setFocused] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [choice, setChoice] = useState<string | null>(null);
  const detail = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  const stale = snapshot.project !== project || snapshot.session !== session;
  const view = snapshot.project;
  const indexes = useMemo(() => ({ captions: new Map(view.captions.map(caption => [caption.id, caption])),
    speakers: new Map(view.speakers.map(speaker => [speaker.id, speaker])) }), [view]);
  const unassigned = useMemo(() => view.captions.filter(caption => caption.speakerId === null).sort((a, b) => a.start - b.start || a.end - b.end), [view]);
  const checks = useMemo(() => new Map(unassigned.map(caption => [caption.id, checkSpeakerRecommendation(view, caption, indexes.captions)])), [unassigned, view, indexes]);
  const counts = useMemo(() => speakerCauseCounts(unassigned), [unassigned]);
  const eligibleCount = [...checks.values()].filter(check => check.eligible).length;
  const visible = useMemo(() => unassigned.filter(caption => (cause === "all" || speakerCauses(caption).includes(cause))
    && (!onlyRecommended || checks.get(caption.id)?.eligible)), [unassigned, cause, onlyRecommended, checks]);
  const ids = useMemo(() => visible.map(caption => caption.id), [visible]);
  const virtual = useCaptionVirtualList(ids, `${view.id}:${snapshot.session}`, "comfortable", focused, setFocused);
  useLayoutEffect(() => {
    if (selected && !visible.some(caption => caption.id === selected)) setSelected(visible.find(c=>!c.deferred)?.id ?? null);
  }, [visible, selected]);
  const position = selected ? ids.indexOf(selected) : -1;
  const caption = visible[position];
  useLayoutEffect(() => {
    setChoice(null);
    if (detail.current) detail.current.scrollTop = 0;
    const list = virtual.listRef.current;
    if (list && position >= 0 && (virtual.layout.offsets[position]! < list.scrollTop ||
      virtual.layout.offsets[position+1]! > list.scrollTop + list.clientHeight)) virtual.revealIndex(position);
  }, [selected, position]);
  const activities = [...(caption?.speakerEvidence?.activity ?? [])].sort((a,b) => b.coverage - a.coverage);
  function advance(assign: boolean) {
    if (!caption || stale) return;
    onStop();
    const next = visible.slice(position+1).find(c=>!c.deferred);
    try {
      if (assign) {
        if (!choice || !onAssign) return;
        const changed = onAssign(snapshot, caption.id, choice);
        setSnapshot({ project: changed, session });
      } else {
        if(!onDefer || caption.reviewed || caption.deferred)return;
        setSnapshot({project:onDefer(snapshot,caption.id),session});
      }
      setChecked(prev => { const keep = new Set(prev); keep.delete(caption.id); return keep; });
      setChoice(null);
      setError("");
      setSelected(next?.id ?? null);
    } catch (cause) { setError((cause as Error).message); }
  }
  const evidence = caption?.speakerEvidence, candidate = evidence?.recommendation;
  const check = caption ? checks.get(caption.id) : undefined;
  const name = (id: string) => indexes.speakers.get(id)?.name || t("이름 없음");
  function resetFilters(nextCause: SpeakerCause | "all", recommended: boolean) {
    onStop(); setChoice(null); setCause(nextCause); setOnlyRecommended(recommended); setChecked(new Set()); virtual.reset();
  }
  function refresh() {
    onStop(); setChoice(null); setSnapshot({ project, session }); setChecked(new Set()); setSelected(null); setError(""); virtual.reset();
  }
  function listen(id: string) {
    const cue = indexes.captions.get(id);
    if (!cue || stale || !mediaAvailable) return;
    const range = speakerReviewRange(cue, view.duration);
    onListen(range.start, range.end, cue.id);
  }
  function close() { onStop(); onClose(); }
  return <Dialog title={t("미배정 보완 검토")} onClose={close}>
    <div className="speaker-review">
      <div className="speaker-review-scroll">
      <p className="dialog-intro">{t("원음을 듣고 검출 활동에서 인물을 직접 선택하세요. 목록 체크박스는 추천 일괄 적용용입니다. 자동 확정하지 않습니다.")}</p>
      <p className="muted">{t("기존 결과에 근거가 없으면 원인 상세 없음으로 표시합니다. 이 창은 새 분석이나 모델 다운로드를 실행하지 않습니다.")}</p>
      {unassigned.length > 0 && unassigned.every(caption => !caption.speakerEvidence) && <p className="info-box">{t("이전 결과에는 화자 활동 근거가 없습니다. 새 분석부터 후보가 생성됩니다.")}</p>}
      {(stale || error) && <p className="error-box" role="alert">{t(stale ? SPEAKER_REVIEW_STALE : error)}</p>}
      <div className="speaker-review-filters">
        <label>{t("미배정 원인")}
          <select value={cause} onChange={event => resetFilters(event.target.value as SpeakerCause | "all", onlyRecommended)}>
            <option value="all">{t("전체 미배정 {count}개", { count: unassigned.length })}</option>
            {SPEAKER_CAUSES.map(reason => <option key={reason} value={reason}>{t(SPEAKER_CAUSE_LABELS[reason])} ({counts[reason]})</option>)}
          </select>
        </label>
        <label className="speaker-review-check"><input type="checkbox" checked={onlyRecommended} onChange={event => resetFilters(cause, event.target.checked)}/>{t("적용 가능한 추천 {count}개", { count: eligibleCount })}</label>
        <button onClick={refresh}><RefreshCw size={14}/>{t("다시 확인")}</button>
      </div>
      <p className="muted">{t("한 자막에 원인이 여러 개면 각 집계에 포함됩니다. 수동 수정·검수 완료·이미 배정된 자막은 보호합니다.")}</p>
      <div className="speaker-review-body">
        <div className="speaker-review-list" ref={virtual.listRef} onFocusCapture={virtual.onFocusCapture} onBlurCapture={virtual.onBlurCapture}>
          {!visible.length ? <p className="speaker-review-empty">{t("조건에 맞는 자막이 없습니다")}</p> : <div role="list" aria-label={t("미배정 자막 목록")} style={{ position: "relative", height: virtual.layout.total }}>
            {virtual.indexes.map(index => {
              const cue = visible[index]!, state = checks.get(cue.id)!;
              return <div key={cue.id} role="listitem" ref={virtual.rowRef(cue.id)} data-caption-id={cue.id}
                aria-posinset={index + 1} aria-setsize={visible.length} className={`speaker-review-row${selected === cue.id ? " selected" : ""}`}
                style={{ transform: `translateY(${virtual.layout.offsets[index]}px)` }}>
                <input type="checkbox" aria-label={t("{time} 후보 선택", { time: formatTime(cue.start) })}
                  disabled={stale || !state.eligible} checked={checked.has(cue.id)} onChange={event => {
                    onStop(); setSelected(cue.id); setChecked(previous => { const next = new Set(previous); if (event.target.checked) next.add(cue.id); else next.delete(cue.id); return next; });
                  }}/>
                <button className="speaker-review-row-button" aria-pressed={selected === cue.id} onClick={() => { onStop(); setSelected(cue.id); }}>
                  <strong>{cue.deferred && t("보류")+" · "}{formatTime(cue.start)} · {cue.text || t("자막")}</strong>
                  <span>{speakerCauses(cue).map(reason => t(SPEAKER_CAUSE_LABELS[reason])).join(" · ")}</span>
                  {state.eligible && <span className="speaker-review-proposal">{t("추천 인물: {name}", { name: name(state.speakerId) })}</span>}
                </button>
              </div>;
            })}
          </div>}
        </div>
        <section ref={detail} className="speaker-review-detail" aria-label={t("선택 자막의 배정 근거")}>
          {!caption ? <p>{t("목록에서 자막을 선택하세요.")}</p> : <>
            <h3 aria-live="polite">{formatTime(caption.start)} — {formatTime(caption.end)}</h3>
            <p className="speaker-review-text">{caption.text}</p>
            <div className="speaker-review-listen"><button disabled={!mediaAvailable || stale} onClick={() => listen(caption.id)}><Play size={14}/>{t("앞뒤 1.5초 함께 듣기")}</button>
              <button disabled={!playing} onClick={onStop}><Square size={13}/>{t("재생 중지")}</button></div>
            {!mediaAvailable && <p className="muted">{t("원음을 들으려면 원본 미디어를 연결하세요.")}</p>}
            {check && !check.eligible && (!activities.length || (caption && protectedTarget(caption))) && <p className="info-box">{t(check.reason)}</p>}
            {!evidence ? <p>{t("원인 상세 없음")}</p> : <>
              <h4>{t("분석 당시 검출 활동")}</h4>
              <p className="muted">{t("비율은 단어 시간과 검출 활동의 중첩량이며 인물 정답 확률이 아닙니다.")}</p>
              {!evidence.activity.length ? <p>{t(evidence.activityTruncated ? "활동 상세 생략" : "화자 활동 없음")}</p> : <fieldset className="observed-activity" disabled={stale || !onAssign || protectedTarget(caption)}>
                <legend>{t("중첩이 큰 순서입니다. 듣고 한 명을 직접 선택하세요.")}</legend>
                {activities.map(activity => <label key={activity.speakerId}>
                  <input type="radio" name="observed-speaker" checked={choice === activity.speakerId}
                    disabled={!indexes.speakers.has(activity.speakerId) || activity.overlapSeconds <= 0}
                    onChange={() => setChoice(activity.speakerId)}/>
                  <strong>{name(activity.speakerId)}</strong>
                  <span>{activity.overlapSeconds.toFixed(3)}s</span>
                  <b>{(activity.coverage * 100).toFixed(1)}%</b>
                </label>)}
              </fieldset>}
              {(evidence.wordsTruncated || evidence.activityTruncated) && <p className="muted">{t("일부 근거가 생략되어 추천 일괄 적용에서 제외됩니다.")}</p>}
              {candidate && <>
                <h4>{t("추천 인물: {name}", { name: name(candidate.speakerId) })}</h4>
                <p>{t("단독 검출 활동과 인접 단어의 경계 근거를 비교한 추천입니다. 다른 사람의 짧은 추임새일 수 있습니다.")}</p>
                <h4>{t("근거 대사 듣기")}</h4>
                {candidate.anchorCaptionIds.map(id => { const anchor = indexes.captions.get(id); return anchor ? <div key={id} className="speaker-review-anchor">
                  <p><strong>{name(anchor.speakerId ?? "")}</strong> · {formatTime(anchor.start)}<br/>{anchor.text}</p>
                  <button disabled={!mediaAvailable || stale} onClick={() => listen(id)}><Play size={14}/>{t("근거 대사 듣기")}</button>
                </div> : <p key={id}>{t("근거 자막이 없습니다.")}</p>; })}
              </>}
            </>}
          </>}
        </section>
      </div>
      <p className="muted">{t("적용은 화자만 바꾸고 원문·시간을 유지합니다. 수동 수정으로 표시하며 검수 완료는 직접 선택하세요. 실행 취소로 되돌릴 수 있습니다.")}</p>
      </div>
      <div className="dialog-actions">
        <button onClick={close}>{t("닫기")}</button>
        {checked.size > 0 && <button disabled={stale} onClick={() => {
          try { onApply(snapshot, checked); } catch (cause) { setError((cause as Error).message); }
        }}><Check size={15}/>{t("선택한 후보 {count}개 적용", { count: checked.size })}</button>}
        {caption && <><span className="review-index">{position+1} / {visible.length}</span>
          <button disabled={stale || !onDefer || caption.reviewed || caption.deferred} onClick={() => advance(false)}>{t("보류 후 다음")}</button>
          <button className="primary" disabled={!choice || stale} onClick={() => advance(true)}>
            {choice && name(choice) + " · "}{t(visible.length > 1 ? "배정 후 다음" : "배정")}</button></>}
        </div>
    </div>
  </Dialog>;
}
