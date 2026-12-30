import type { Caption, Speaker } from "./domain";
import type { AsrProvider } from "./cloudAsr";
import { clientDiagnostics, recordTiming } from "./diagnostics";
import { checkedRestoredMedia, isDesktopMediaSource, type MediaSource } from "./mediaSource";

export type MediaInfo = {
  id: string;
  name: string;
  duration: number;
  audioTracks: { index: number; label: string; channels: number }[];
  url: string;
  hasVideo?: boolean;
  frameRate?: number | null;
  frameRateFraction?: string | null;
  bytes?: number;
  sha256?: string;
};
export type Health = {
  status: string;
  ffmpeg: boolean;
  ffprobe: boolean;
  engines: { whisper: boolean; nemotron: boolean; qwen?: boolean; cohere?: boolean };
  engineIssues?: { nemotron: string | null; qwen?: string | null; cohere?: string | null };
  cohereModels?: { nano: boolean; full: boolean };
  gpu?: { available: boolean; name: string | null; deviceCount: number; computeTypes: string[]; reason: string | null };
  defaults?: { device: 'cuda' | 'cpu'; whisperModel: string; computeType: string };
  detail?: string;
};
export function analysisBlockReason(
  health: Health | null,
  diarization = true,
  asrProvider: AsrProvider = "local",
  localAsrEngine: "whisper" | "qwen" | "cohere" = "whisper",
  cohereModel: "nano" | "full" = "nano",
): string | null {
  if (!health) return "분석 서버의 준비 상태를 확인하지 못했습니다.";
  if (!health.ffmpeg || !health.ffprobe)
    return "미디어 처리에 필요한 FFmpeg와 FFprobe가 준비되지 않았습니다.";
  if (asrProvider === "local" && localAsrEngine === "qwen" && !health.engines.qwen)
    return health.engineIssues?.qwen?.trim() || "Qwen 음성 인식·시간 정렬 실행환경이 준비되지 않았습니다.";
  if (asrProvider === "local" && localAsrEngine === "cohere" && (!health.engines.cohere || !health.cohereModels?.[cohereModel]))
    return "선택한 로컬 Cohere 모델을 준비한 뒤 분석 창을 다시 열어 주세요.";
  if (asrProvider === "local" && localAsrEngine === "whisper" && !health.engines.whisper)
    return "음성 인식에 필요한 Whisper 실행환경이 준비되지 않았습니다.";
  if (diarization && !health.engines.nemotron)
    return health.engineIssues?.nemotron?.trim() ||
      "현재 앱 또는 서버에 Nemotron 화자 구분 실행환경이 준비되지 않았습니다. 필수 구성요소의 설치 상태를 확인해야 합니다.";
  return null;
}
export type AnalysisResult = {
  overlapReview?: import("./overlapReview").OverlapQueue;
  captions: Caption[];
  speakers: Speaker[];
  duration: number;
  warnings: string[];
};
export type Job = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  stage: string;
  progress: number;
  createdAt?: string;
  updatedAt?: string;
  recognitionPreview?: { lines: string[]; updatedAt: string };
  error?: string;
  result?: AnalysisResult;
  cancelRequested?: boolean;
  canForceCancel?: boolean;
  forceCancelRequested?: boolean;
  queue?: {
    position: number;
    waitingCount: number;
    workerAvailable: boolean;
    blockingJob: { id: string; projectName: string; mediaName: string; stage: string; progress: number; cancelRequested: boolean; canForceCancel?: boolean; forceCancelRequested?: boolean } | null;
  };
};
export class ApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); this.name = "ApiError"; }
}
export async function request<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  let response: Response;
  // Record the operation, never request bodies, query strings or reflected validation input.
  const operation = `${options?.method ?? "GET"} ${url.split("?")[0]!.replace(/\/[a-f0-9]{32}(?=\/|$)/gu, "/:id")}`;
  try {
    response = await fetch(url, { ...options, signal: options?.signal ?? AbortSignal.timeout(15_000) });
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) clientDiagnostics.record("api", "connection-failed", operation);
    throw error;
  }
  if (!response.ok) {
    if (response.status !== 404) clientDiagnostics.record("api", "request-failed", `${operation} (${response.status})`);
    let message = `요청 실패 (${response.status})`;
    try {
      const body = await response.json();
      message =
        typeof body.detail === "string"
          ? body.detail
          : JSON.stringify(body.detail ?? body);
    } catch {
      /* not JSON */
    }
    throw new ApiError(message, response.status);
  }
  try { return await response.json() as T; }
  catch (error) { clientDiagnostics.record("api", "invalid-response", operation); throw error; }
}
// Each editor keeps the same File object. Concurrent dialog mounts share a
// single upload; later mounts validate the saved ID after server restarts or
// manual cleanup. Filenames never establish identity.
const mediaUploads = new WeakMap<File, { info?: MediaInfo; pending?: Promise<MediaInfo> }>();
/** Metadata only, for display. Revalidate with uploadMedia before starting work. */
export function mediaMetadata(file:MediaSource) {
  return isDesktopMediaSource(file) ? file.media : mediaUploads.get(file)?.info;
}
export function uploadMedia(file: MediaSource): Promise<MediaInfo> {
  if (isDesktopMediaSource(file)) {
    // A cache eviction requires reconnecting the physical original. Never upload
    // an empty placeholder or silently reuse a different cache identity.
    return request<MediaInfo>(`/api/media/${file.media.id}`).then(info => checkedRestoredMedia(info, { sha256: file.media.sha256!, bytes: file.size }).media);
  }
  const entry = mediaUploads.get(file) ?? {};
  mediaUploads.set(file, entry);
  if (entry.pending) return entry.pending;
  const operation = async () => {
    if (entry.info) {
      try { return entry.info = await request<MediaInfo>(`/api/media/${entry.info.id}`); }
      catch (error) { if (!(error instanceof ApiError) || error.status !== 404) throw error; entry.info = undefined; }
    }
    const desktop = typeof window !== "undefined" ? window.voicesubsepDesktop : undefined;
    const imported = await desktop?.importMedia?.(file);
    if (imported?.status === "ready") {
      if (imported.timings) {
        const {copyMs,probeMs,commitMs} = imported.timings;
        recordTiming("import", {copyMs,probeMs,commitMs});
      }
      return entry.info = imported.media;
    }
    if (imported?.status === "error") throw new ApiError(imported.message, imported.httpStatus);
    entry.info = await request<MediaInfo>("/api/media", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-Media-Name": encodeURIComponent(file.name), "X-Media-Size": String(file.size) },
      body: file,
      signal: AbortSignal.timeout(30 * 60_000),
    });
    return entry.info;
  };
  entry.pending = operation().finally(() => { entry.pending = undefined; });
  return entry.pending;
}
export function download(
  name: string,
  text: string,
  mime = "text/plain;charset=utf-8",
) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
