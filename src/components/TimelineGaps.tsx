import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Play, Square } from "lucide-react";
import { formatTime, MAX_CUTS, type Project } from "../domain";
import { buildKeepSpans } from "../cuts";
import { useI18n } from "../i18n";
import { applySpeechGaps, speechGaps } from "../timelineWords";
import { Dialog } from "./Dialog";

const PAGE = 20;

export function TimelineGaps({ source, current, update, previewRange, stopRange, onClose }: {
  source: Project; current: Project;
  update: (change: (project: Project) => Project) => void;
  previewRange?: (start: number, end: number) => void;
  stopRange?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [minimum, setMinimum] = useState(1);
  const [padding, setPadding] = useState(.15);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<number>());
  const [error, setError] = useState("");
  const gaps = useMemo(() => speechGaps(source, minimum, padding), [source, minimum, padding]);
  const limit = useMemo(() => MAX_CUTS - Math.max(source.cuts?.length ?? 0,
    buildKeepSpans(source.cuts ?? [], source.duration).length), [source]);
  const start = page * PAGE;
  const rows = gaps.slice(start, start + PAGE);
  const saved = [...selected].reduce((sum, index) => sum + gaps[index].end - gaps[index].start, 0);
  const stale = current !== source;
  const warning = stale ? t("검토 중 프로젝트가 변경되었습니다. 다시 확인한 뒤 후보를 선택하세요.") :
    limit <= 0 || selected.size > limit ? t("최대 200개 구간까지 제외할 수 있습니다.") : error;
  function reset() {
    stopRange?.();
    setSelected(new Set());
    setPage(0);
    setError("");
  }
  function close() {
    stopRange?.();
    onClose();
  }
  function apply() {
    try {
      update(p => applySpeechGaps(p, source, gaps, selected));
      close();
    } catch (cause) { setError(t((cause as Error).message)); }
  }
  return <Dialog title={t("발화 공백 검토")} onClose={close}>
    <p>{t("단어 사이의 시간으로 찾은 후보입니다. 음악이나 인식되지 않은 말이 있을 수 있으니 듣고 선택하세요. 원본은 유지됩니다.")}</p>
    <div className="gap-settings">
      <label>{t("최소 공백")}<select value={minimum} onChange={e => { reset(); setMinimum(Number(e.target.value)); }}>
        {[.5, .8, 1, 1.5, 2, 3, 5].map(n => <option key={n} value={n}>{n} s</option>)}
      </select></label>
      <label>{t("양쪽에 남길 시간")}<select value={padding} onChange={e => { reset(); setPadding(Number(e.target.value)); }}>
        {[.05, .1, .15, .2].map(n => <option key={n} value={n}>{n} s</option>)}
      </select></label>
      <button aria-label={t("구간 재생 정지")} disabled={!stopRange || !previewRange} onClick={stopRange}><Square size={13}/></button>
    </div>
    {!gaps.length ? <p>{t("조건에 맞는 공백이 없습니다. 단어 시간이 있는 자막이 필요합니다.")}</p> : <>
      <div className="gap-pages">
        <span>{start + 1}–{start + rows.length} / {gaps.length}</span>
        <button disabled={page === 0} aria-label={t("이전 페이지")} onClick={() => setPage(page - 1)}><ChevronLeft size={14}/></button>
        <button disabled={start + PAGE >= gaps.length} aria-label={t("다음 페이지")} onClick={() => setPage(page + 1)}><ChevronRight size={14}/></button>
        <button disabled={!selected.size} onClick={() => { setSelected(new Set()); setError(""); }}>{t("선택 해제")}</button>
      </div>
      <div className="gap-candidates" key={page}>
        {rows.map((gap, offset) => {
          const index = start + offset;
          const range = `${formatTime(gap.start)} – ${formatTime(gap.end)}`;
          const context = `${gap.before} … ${gap.after}`;
          return <div key={index} className="gap-candidate">
            <label>
              <input type="checkbox" checked={selected.has(index)} disabled={stale}
                onChange={event => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(index); else next.delete(index);
                  setSelected(next); setError("");
                }}/>
              <span><strong title={context}>{context}</strong><time>{range}</time></span>
              <span>{(gap.end - gap.start).toFixed(2)} s</span>
            </label>
            <button disabled={!previewRange || stale} aria-label={t("앞뒤 포함 듣기 {range}", { range })}
              onClick={() => previewRange?.(Math.max(0, gap.start - .5), Math.min(source.duration, gap.end + .5))}>
              <Play size={13}/>{t("앞뒤 포함 듣기")}</button>
          </div>;
        })}
      </div>
    </>}
    {warning && <p className="inline-error" role="alert">{warning}</p>}
    <div className="dialog-actions gap-actions">
      <span aria-live="polite">{t("선택 {count}개 · {time} 단축", { count: selected.size, time: formatTime(saved) })}</span>
      <button onClick={close}>{t("취소")}</button>
      <button className="primary" disabled={!selected.size || !!warning} onClick={apply}>{t("선택한 공백 제외")}</button>
    </div>
  </Dialog>;
}
