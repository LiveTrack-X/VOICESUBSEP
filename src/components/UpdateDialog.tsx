import { Download, RefreshCw } from "lucide-react";
import { useI18n } from "../i18n";
import { Dialog } from "./Dialog";
import { updateHeading, UpdatePreference, useDesktopUpdates } from "./UpdateStatus";

export function UpdateDialog({ onClose, onSave, analyzing = false }:{
  onClose:()=>void; onSave?:()=>void; analyzing?:boolean;
}) {
  const { t, locale } = useI18n();
  const updates = useDesktopUpdates();
  const { status, busy, error, act } = updates;
  const state = status?.state;
  const installing = state === "installing";
  const download = state === "available" || (state === "error" && status?.retry === "download");
  const disabled = busy || state === "checking" || state === "downloading" || installing;
  const progress = Math.floor(status?.progress ?? 0);
  const problem = error ? t(error)
    : status?.error === "fetch failed" || status?.error === "Failed to fetch"
      ? t("업데이트 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.")
    : status?.error === "The operation was aborted due to timeout"
      ? t("업데이트 서버 응답이 늦습니다. 잠시 후 다시 시도하세요.")
    : status?.error;
  const size = (bytes:number) => bytes>=1e9
    ? (bytes/1e9).toLocaleString(locale,{ maximumFractionDigits:2 })+" GB"
    : (bytes/1e6).toLocaleString(locale,{ maximumFractionDigits:1 })+" MB";
  return <Dialog title={t("앱 업데이트")} onClose={onClose} closeDisabled={installing}>
    <div className="update-summary">
      <span>VOICESUBSEP {status?.currentVersion}</span>
      {status?.checkedAt && <small>{t("마지막 확인")} · {new Date(status.checkedAt).toLocaleString(locale)}</small>}
    </div>
    <h3 aria-live="polite">{status ? t(installing && status.message ? status.message : updateHeading(status))
      : error ? t("업데이트를 완료하지 못했습니다") : t("버전 정보를 확인하고 있습니다…")}</h3>
    {status?.availableVersion && <p className="update-summary">
      <strong>{t("새 버전 {version}", { version: status.availableVersion })}</strong>
      {!!status.downloadBytes && <span>{state==="downloading" && status.transferred !== undefined &&
        size(status.transferred)+" / "}{size(status.downloadBytes)}</span>}
      {status.releasePage && <a href={status.releasePage} target="_blank" rel="noopener noreferrer">{t("변경 사항 보기")}</a>}
    </p>}
    {state==="unconfigured" && <p>{t(status?.message || "업데이트 배포 준비 중")}</p>}
    {state==="downloading" && <div className="update-meter">
      <progress aria-label={t("업데이트 진행률")} max={100} value={progress}/><strong>{progress}%</strong>
    </div>}
    {(state==="downloading" || state==="available") && <p>{t("이 창을 닫아도 앱 상단에서 진행 상황을 확인할 수 있습니다.")}</p>}
    {state==="downloaded" && <p className="info-box">{t("설치하면 앱이 재시작됩니다. 프로젝트를 저장하고 진행 중인 분석을 마친 뒤 설치하세요. 다운로드한 음성 모델은 유지됩니다.")}</p>}
    {state==="downloaded" && analyzing && <p role="alert">{t("분석이 끝난 뒤 설치할 수 있습니다.")}</p>}
    {problem && <p role="alert" className="error-box">{problem}</p>}
    {state==="error" && status?.retry==="check" && status.autoCheck &&
      <p>{t("확인에 실패하면 앱이 열려 있는 동안 30분 뒤 다시 확인합니다.")}</p>}
    {state==="error" && status?.retry==="download" &&
      <p>{t("검증된 파일은 재사용하고, 중단된 파일은 처음부터 다시 받습니다.")}</p>}
    {!installing && <UpdatePreference {...updates}/>}
    <div className="dialog-actions">
      <button onClick={onClose} disabled={installing}>{t("닫기")}</button>
      {state==="downloaded" && onSave && <button onClick={onSave}>{t("현재 프로젝트 저장")}</button>}
      {download && <button disabled={disabled} onClick={()=>void act("checkUpdate")}>{t("업데이트 확인")}</button>}
      {download ? <button className="primary" disabled={disabled} onClick={()=>void act("downloadUpdate")}>
        <Download size={16}/>{state==="error"?t("다운로드 재시도"):t("다운로드")}</button>
      : state==="downloaded" ? <button className="primary" disabled={disabled || analyzing} onClick={()=>void act("installUpdate")}>{t("설치하고 재시작")}</button>
      : !installing && state!=="downloading" && <button className="primary" disabled={disabled || (!status?.configured && !error)}
          onClick={()=>void act("checkUpdate")}><RefreshCw size={16}/>{status?.retry==="install"?t("설치 준비 다시 확인"):t("업데이트 확인")}</button>}
    </div>
  </Dialog>;
}
