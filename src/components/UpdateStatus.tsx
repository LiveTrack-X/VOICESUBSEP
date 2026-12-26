import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowDownToLine, CheckCircle2, RefreshCw } from "lucide-react";
import type { DesktopBridge, UpdateStatus } from "../desktop";
import { useI18n } from "../i18n";
import "./update-status.css";

type Action = "checkUpdate" | "downloadUpdate" | "installUpdate";
const labels: Record<UpdateStatus["state"], string> = {
  unconfigured: "업데이트 배포 준비 중", idle: "업데이트를 확인할 수 있습니다", checking: "새 버전 확인 중…",
  available: "새 버전이 있습니다", "not-available": "최신 버전입니다", downloading: "업데이트 다운로드 중…",
  downloaded: "설치할 준비가 되었습니다", installing: "업데이트를 설치합니다…", error: "업데이트를 완료하지 못했습니다",
};

// The desktop process owns the state. A slow initial IPC response must never
// overwrite progress that arrived through the event subscription first.
export function currentUpdate(old: UpdateStatus | null, next: UpdateStatus) {
  return old && (old.revision ?? 0) > (next.revision ?? 0) ? old : next;
}
export function useDesktopUpdates() {
  const [status, setStatus] = useState<UpdateStatus|null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const bridge = typeof window === "undefined" ? undefined : window.voicesubsepDesktop;
  function accept(s: UpdateStatus) { setStatus(previous => currentUpdate(previous,s)); }
  useEffect(() => {
    if (!bridge?.onUpdateStatus || !bridge.updateStatus) return;
    let alive = true;
    const unsubscribe = bridge.onUpdateStatus(s => { if (alive) { accept(s); setError(""); } });
    void bridge.updateStatus().then(s => { if (alive) accept(s); })
      .catch(() => { if (alive) setError("업데이트 상태를 읽을 수 없습니다. 다시 확인하세요."); });
    return () => { alive = false; unsubscribe(); };
  }, [bridge]);

  async function send(request:(b:DesktopBridge)=>Promise<UpdateStatus>) {
    if (!bridge || pending.current) return;
    pending.current = true;
    setBusy(true); setError("");
    try { accept(await request(bridge)); }
    catch { setError("업데이트 상태를 읽을 수 없습니다. 다시 확인하세요."); }
    finally { pending.current = false; setBusy(false); }
  }
  const act = (action:Action) => send(b => b[action]());
  const toggle = (enabled:boolean) => send(b => b.setAutoUpdateCheck ? b.setAutoUpdateCheck(enabled) : b.updateStatus());
  return { status, busy, error, act, toggle };
}
export function updateHeading(status: UpdateStatus) {
  if (status.state === "downloading" && status.phase === "assemble") return "설치 파일 조립 및 검증 중…";
  if (status.state === "error" && status.retry === "check") return "새 버전을 확인하지 못했습니다";
  if (status.state === "error" && status.retry === "download") return "업데이트 다운로드가 중단되었습니다";
  return labels[status.state];
}

export function UpdateButton({onOpen}:{onOpen:()=>void}) {
  const { t } = useI18n();
  const { status, error } = useDesktopUpdates();
  const state = error ? "error" : status?.state;
  const badge = state === "available" ? t("새 버전 {version}",{version:status?.availableVersion ?? ""})
    : state === "downloading" ? Math.floor(status?.progress??0)+"%"
    : state === "downloaded" ? t("설치 준비 완료") : "";
  const Icon = state === "error" ? AlertCircle : state === "downloaded" ? CheckCircle2
    : state === "available" || state === "downloading" ? ArrowDownToLine : RefreshCw;
  const tip = error ? t(error) : status ? t(updateHeading(status)) : t("앱 업데이트");
  return <><button className="update-button" data-state={state} aria-label={t("앱 업데이트")} aria-describedby="update-announcement"
    title={[t("앱 업데이트"),tip,badge].filter(Boolean).join(" · ")} onClick={onOpen}>
    <Icon size={17} aria-hidden="true"/>
    {badge && <span>{badge}</span>}
  </button>
    <span id="update-announcement" className="sr-only" role="status">
      {state === "available" || state === "downloaded" ? badge : state === "error" ? tip : ""}
    </span></>;
}

export function UpdatePreference({status,toggle,busy}:ReturnType<typeof useDesktopUpdates>) {
  const { t } = useI18n();
  if (!status?.configured || status.autoCheck === undefined || typeof window === "undefined" || !window.voicesubsepDesktop?.setAutoUpdateCheck) return null;
  return <div className="update-preference">
    <label><input type="checkbox" checked={status.autoCheck} disabled={busy}
      onChange={event=>void toggle(event.currentTarget.checked)}/>{t("새 버전 자동 확인")}</label>
    <small>{t("앱 시작 10초 후와 사용 중 하루 한 번 확인합니다. 다운로드와 설치는 직접 선택합니다.")}</small>
    {status.preferenceError && <p role="alert" className="error-box">{t("자동 확인 설정을 읽거나 저장하지 못해 이번 실행에서는 껐습니다. 저장 공간과 권한을 확인하세요.")}</p>}
  </div>;
}

export function UpdateSettings({onOpen,disabled}:{onOpen:()=>void;disabled:boolean}) {
  const { t } = useI18n();
  const updates = useDesktopUpdates();
  const {status,error}=updates;
  return <section className="settings-section" aria-labelledby="settings-update-heading">
    <h3 id="settings-update-heading">{t("앱 업데이트")}</h3>
    <UpdatePreference {...updates}/>
    <div className="settings-actions">
      <button onClick={onOpen} disabled={disabled}>{t("업데이트 열기")}</button>
      {status && <span>{t(updateHeading(status))} {status.availableVersion}</span>}
    </div>
    {error && <p role="alert" className="error-box">{t(error)}</p>}
  </section>;
}
