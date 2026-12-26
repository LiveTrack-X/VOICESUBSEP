import { useEffect, useState, type RefObject } from "react";
import type { RestoreProgress } from "../desktop";
import { useI18n } from "../i18n";

export function ConnectionStatus({ progress, cancel }: { progress: RefObject<RestoreProgress | null>; cancel: () => void }) {
  const { t } = useI18n();
  const [start] = useState(Date.now);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(Date.now() - start), 400);
    return () => clearInterval(timer);
  }, [start]);
  const event = progress.current;
  const measured = event && event.stage !== "prepare" && event.total > 0 && event.bytes < event.total;
  const label = !event ? "원본 연결 확인 중" : !measured ? "재생 준비 중" :
    event.stage === "verify" ? "원본 내용 확인 중" : event.stage === "cache" ? "저장된 사본 확인 중" : "로컬 작업 공간으로 복사 중";
  return <div className="connection-progress">
    <span role="status">{t(label)}</span>
    <progress aria-label={t(label)} value={measured ? event.bytes : undefined} max={measured ? event.total : 1}/>
    <span>{measured && Math.floor(event.bytes / event.total * 100) + "% · "}{t("{seconds}초 경과", { seconds: Math.floor(elapsed / 1000) })}</span>
    <button onClick={cancel}>{t("연결 취소")}</button>
  </div>;
}
