import { useMemo, useState } from "react";
import { download } from "../api";
import { type Project, safeFilename } from "../domain";
import { useI18n } from "../i18n";
import { segmentationCues } from "../utterance";

export function SegmentationExport({ project }: { project: Project }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [speaker, setSpeaker] = useState("");
  const result = useMemo(() => {
    if (!open) return null;
    try { return segmentationCues(project, speaker || null); }
    catch { return null; }
  }, [project, open, speaker]);
  if (!project.captions.length) return null;
  return <details className="export-section utterance-export" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("발화 구간 내보내기")} · TTS</summary>
    {open && <>
      <p>{t("원본 시간 기준 대사와 단어 시각을 저장합니다. 다른 인물과 컷 구간은 보호합니다.")}</p>
      <div className="export-speakers">
        <select aria-label={t("대상 인물")} value={speaker} onChange={e => setSpeaker(e.target.value)}>
          <option value="">{t("모든 인물")}</option>
          {project.speakers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button disabled={!result || result.candidates + result.held === 0} onClick={() => {
          if (result) download(safeFilename(project.name) + "-cues.json", JSON.stringify(result.rows, null, 2), "application/json");
        }}>{t("구간 JSON 저장")}</button>
      </div>
      {result ? <p role="status">{t("후보 {ready} · 검수 필요 {hold} · 보호 자막 {blocked}",
        { ready: result.candidates, hold: result.held, blocked: result.protectedCount })}</p>
        : <p role="alert">{t("자막과 컷 시간을 확인하세요.")}</p>}
      <p>{t("오디오는 포함되지 않습니다. 원본과 시간이 같은 WAV를 사용하세요.")}</p>
    </>}
  </details>;
}
