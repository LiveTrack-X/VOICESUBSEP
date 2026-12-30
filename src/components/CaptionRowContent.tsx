import { memo, type RefObject } from "react";
import { Check, Play } from "lucide-react";
import { formatTime, type Caption, type Speaker } from "../domain";
import { MAX_CAPTION_TEXT } from "../editorOperations";
import { readableSpeakerColor } from "../speakerColor";
import { reviewReasonLabels, SPEECH_REVIEW_HINT } from "../reviewReasons";
import { useI18n } from "../i18n";

export type CaptionRowActions = {
  preview: (time:number,id:string)=>void;
  editTime: (cue:Caption,edge:"start"|"end",value:string,input:HTMLInputElement)=>void;
  edit: (id:string, change:Partial<Caption>)=>void;
  check: (id:string,checked:boolean)=>void;
  remember: (id:string,input:HTMLTextAreaElement)=>void;
};

/** The row shell moves, focuses and changes playback classes independently of
 * its inputs. Event handlers always read the latest committed editor actions. */
export const CaptionRowContent = memo(function CaptionRowContent({
  caption:c, checked, compact, speakerOptions, color, surface, actions,
}: {
  caption:Caption; checked:boolean; compact:boolean; speakerOptions:Speaker[];
  color?:string; surface:string; actions:RefObject<CaptionRowActions>;
}) {
  const { t } = useI18n();
  return <>
    <div className="caption-times">
      <button
        className="seek-button"
        aria-label={t("{time} 구간 재생", { time: formatTime(c.start) })}
        onClick={(e) => {
          e.stopPropagation();
          actions.current.preview(c.start, c.id);
        }}
      >
        <Play size={13} className="caption-seek-icon" aria-hidden="true" />
        <span className="caption-seek-time">{formatTime(c.start).slice(0, 8)}</span>
      </button>
      <input
        key={`s${c.start}`}
        aria-label={t("시작 시간 {id}", { id: c.id })}
        defaultValue={formatTime(c.start)}
        onBlur={(e) => actions.current.editTime(c, "start", e.target.value, e.target)}
      />
      <input
        key={`e${c.end}`}
        aria-label={t("종료 시간 {id}", { id: c.id })}
        defaultValue={formatTime(c.end)}
        onBlur={(e) => actions.current.editTime(c, "end", e.target.value, e.target)}
      />
    </div>
    <select
      className="caption-speaker"
      aria-label={t("화자 {id}", { id: c.id })}
      style={{
        color: readableSpeakerColor(color,surface),
        backgroundColor: "var(--surface)",
      }}
      value={c.speakerId ?? ""}
      onChange={(e) =>
        actions.current.edit(c.id, {
          speakerId: e.target.value || null,
          reasons: e.target.value
            ? c.reasons.filter((r) => r !== "unassigned")
            : [...new Set([...c.reasons, "unassigned" as const])],
        })
      }
    >
      <option value="">{t('미배정')}</option>
      {speakerOptions.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name || t("이름 없음")}
        </option>
      ))}
    </select>
    <div className="caption-content">
      {c.style && Object.keys(c.style).length > 0 && (
        <span className="caption-style-marker">{t('개별 스타일')}</span>
      )}
      <textarea
        data-caption-text="true"
        aria-label={t("자막 내용 {id}", { id: c.id })}
        value={c.text}
        rows={compact ? 1 : 2}
        maxLength={MAX_CAPTION_TEXT}
        onSelect={event=>actions.current.remember(c.id, event.currentTarget)}
        onChange={(e) =>
          actions.current.edit(c.id, { text: e.target.value })
        }
      />
      {c.deferred && <span className="review-held">{t("보류")}</span>}
      {c.reasons.length > 0 && !c.reviewed && (
        <div className="review-reasons">
          {c.reasons.map((r) => (
            <span key={r} title={r === "speech_uncertain" ? t(SPEECH_REVIEW_HINT) : undefined}>{t(reviewReasonLabels[r] ?? r)}</span>
          ))}
        </div>
      )}
    </div>
    <div className="caption-review-controls">
      <input type="checkbox" aria-label={t("자막 선택 {id}", { id: c.id })} checked={checked}
        onClick={(event) => event.stopPropagation()} onChange={(event) => {
          actions.current.check(c.id,event.target.checked);
        }} />
    <button
      className={`review-button ${c.reviewed ? "done" : ""}`}
      aria-label={t("검수 완료 {id}", { id: c.id })}
      aria-pressed={c.reviewed}
      title={c.reviewed ? t("검수 완료 취소") : t("검수 완료")}
      onClick={() => actions.current.edit(c.id, { reviewed: !c.reviewed })}
    >
      <Check size={15} />
    </button>
    </div>
  </>;
});
