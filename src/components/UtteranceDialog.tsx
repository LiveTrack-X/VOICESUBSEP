import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Play, Square } from "lucide-react";
import { ApiError, request, uploadMedia, type MediaInfo } from "../api";
import { formatTime, type Caption, type Project } from "../domain";
import { useI18n } from "../i18n";
import { assertProjectMedia } from "../mediaIdentity";
import type { MediaSource } from "../mediaSource";
import { waveformPath } from "../timelineEditing";
import { applyEdges, decodeWindow, RATE, reviewEdges, reviewWindow } from "../utterance";
import { Dialog } from "./Dialog";
import "./utterance.css";

type Props = {
  project: Project; file: MediaSource; caption: Caption; captions: Caption[];
  onClose: () => void; onNavigate: (c: Caption) => void;
  onApply: (change: (p: Project) => Project, next?: Caption) => void;
};
type Span = Pick<Caption, "start" | "end">;
const times = (span: Span) => formatTime(span.start) + " – " + formatTime(span.end);

export function UtteranceDialog({ project, file, caption, captions, onClose, onNavigate, onApply }: Props) {
  const { t } = useI18n();
  const [attempt, retry] = useState(0);
  const [media, setMedia] = useState<MediaInfo>();
  const [failed, setFailed] = useState(false);
  const [track, setTrack] = useState<number>();
  const index = captions.indexOf(caption);
  const next = index >= 0 ? captions[index + 1] : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const range = useMemo(() => reviewWindow(project, caption), [project, caption]);
  useEffect(() => {
    let active = true;
    setFailed(false);
    uploadMedia(file).then(info => {
      assertProjectMedia(project, info);
      if (!info.audioTracks.length) throw new Error();
      if (active) { setMedia(info); setTrack(previous => info.audioTracks.some(a => a.index === previous) ? previous : info.audioTracks[0].index); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [file, project.id, project.mediaIdentity?.sha256, project.mediaIdentity?.bytes, attempt]);
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          event.target instanceof HTMLSelectElement || !panel.current?.closest('[role="dialog"]')?.contains(event.target as Node)) return;
      if (event.key === "ArrowLeft" && index > 0) onNavigate(captions[index - 1]);
      else if (event.key === "ArrowRight" && next) onNavigate(next);
      else if (event.key === "1" || event.key === "2")
        panel.current.querySelector<HTMLButtonElement>(`[data-listen="${event.key}"]`)?.click();
      else return;
      event.preventDefault();
    }
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [index, next, captions, onNavigate]);
  return <Dialog title={t("발화 경계 검수")} onClose={onClose}>
    <div className="utterance" ref={panel}>
      <div className="utterance-tools">
        <button disabled={index <= 0} aria-label={t("이전 자막")} onClick={() => onNavigate(captions[index - 1])}><ChevronLeft size={16}/></button>
        <span aria-live="polite">{index + 1} / {captions.length}</span>
        <button disabled={index < 0 || index + 1 >= captions.length} aria-label={t("다음 자막")} onClick={() => onNavigate(captions[index + 1])}><ChevronRight size={16}/></button>
        {media && <select aria-label={t("오디오 트랙")} value={track} onChange={e => setTrack(Number(e.target.value))}>
          {media.audioTracks.map(a => <option key={a.index} value={a.index}>{a.label}</option>)}
        </select>}
      </div>
      <div className="utterance-text">
        <small>{project.speakers.find(s => s.id === caption.speakerId)?.name ?? t("미배정")}</small>
        <p>{caption.text}</p>
      </div>
      {!range ? <p role="status">{t("30초 이내이며 제외 구간과 겹치지 않는 자막을 선택하세요.")}</p>
        : failed ? <button onClick={() => retry(attempt + 1)}>{t("원본 확인 실패 · 다시 시도")}</button>
        : media && track !== undefined ? <Compare key={JSON.stringify([caption.id, track])}
          {...{ project, caption, track, range, onApply, next }} id={media.id}/>
        : <p role="status">{t("원본 확인 중")}</p>}
    </div>
  </Dialog>;
}

function Compare({ project, caption, track, range, onApply, id, next }:
  Pick<Props, "project" | "caption" | "onApply"> & { track: number; range: Span; id: string; next?: Caption }) {
  const { t } = useI18n();
  const [pcm, setPcm] = useState<Float32Array<ArrayBuffer>>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [playing, setPlaying] = useState("");
  const [audioError, setAudioError] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const frame = useRef<number>(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]);
    const path = `/api/media/${id}/waveform?preview=true&audioTrack=${track}&start=${range.start}&end=${range.end}`;
    setFailed(false);
    async function load(tries: number) {
      try {
        const data = await request<Parameters<typeof decodeWindow>[0]>(path, { signal });
        if (!controller.signal.aborted) setPcm(decodeWindow(data, id, track, range));
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 429 && tries < 2)
          timer = window.setTimeout(() => void load(tries + 1), 500);
        else setFailed(true);
      }
    }
    let timer = window.setTimeout(() => void load(0), 100);
    return () => {
      controller.abort(); clearTimeout(timer); cancelAnimationFrame(frame.current);
      if (source.current) { source.current.onended = null; source.current.stop(); }
      void audio.current?.close();
      audio.current = null;
    };
  }, [id, track, range, attempt]);

  const review = useMemo(() => pcm && reviewEdges(project, caption, range, pcm), [project, caption, range, pcm]);
  if (failed) return <button onClick={() => retry(attempt + 1)}>{t("파형 다시 불러오기")}</button>;
  if (!review || !pcm) return <p role="status">{t("파형 불러오는 중")}</p>;
  const { candidate, levels, secondsPerPoint, reason } = review;
  const duration = range.end - range.start;
  const box = (span: Span) => ({ left: (span.start - range.start) * 100 / duration + "%",
    width: (span.end - span.start) * 100 / duration + "%" });
  function listen(span: Span, name: string) {
    cancelAnimationFrame(frame.current);
    if (source.current) { source.current.onended = null; source.current.stop(); source.current = null; }
    setPlaying("");
    if (playing === name || !pcm) return;
    try {
      setAudioError(false);
      const context = audio.current ??= new AudioContext();
      const node = context.createBufferSource();
      node.buffer = context.createBuffer(1, pcm.length, RATE);
      node.buffer.copyToChannel(pcm, 0);
      node.connect(context.destination);
      source.current = node;
      node.onended = () => { cancelAnimationFrame(frame.current); source.current = null; setPlaying(""); };
      const begin = context.currentTime;
      function position() {
        if (!playhead.current || source.current !== node) return;
        const now = Math.min(span.end, span.start + context.currentTime - begin);
        playhead.current.style.left = (now - range.start) * 100 / duration + "%";
        frame.current = requestAnimationFrame(position);
      }
      node.start(0, span.start - range.start, span.end - span.start);
      position();
      setPlaying(name);
    } catch { setAudioError(true); }
  }
  const preview = (label: string, span: Span, key?: string) => <button aria-pressed={playing === label} data-listen={key} aria-keyshortcuts={key}
    onClick={() => listen(span, label)}>{playing === label ? <Square size={14}/> : <Play size={14}/>}{t(label)}</button>;
  return <>
    <div className="utterance-wave" aria-hidden="true">
      {candidate && <i style={box(candidate)}/>}
      <b style={box(caption)}/>
      <svg viewBox="0 0 1000 32" preserveAspectRatio="none">
        <path d={waveformPath(levels, secondsPerPoint, duration)}/>
      </svg>
      <div ref={playhead} hidden={!playing}/>
    </div>
    <div className="utterance-row">{preview("현재 구간", caption, "1")}<time>{times(caption)}</time></div>
    {candidate && <div className="utterance-row suggested">{preview("경계 제안", candidate, "2")}
      <time>{times(candidate)}</time>
      <span>{candidate.start < caption.start ? "−" : ""}{Math.round((caption.start - candidate.start) * 1000)} / +{Math.round((candidate.end - caption.end) * 1000)} ms</span>
    </div>}
    <div className="utterance-tools">
      {preview("앞뒤 문맥", range)}
      {preview("첫 음절", { start: Math.max(range.start, caption.start - .7), end: Math.min(range.end, caption.start + .7) })}
      {preview("말끝", { start: Math.max(range.start, caption.end - .7), end: Math.min(range.end, caption.end + .7) })}
    </div>
    <p role="status">{t(reason || "주황색은 추가되는 시간입니다. 옆 대사가 섞이지 않았는지 들어보세요.")}</p>
    <small className="utterance-keys">{t("1 현재 구간 · 2 경계 제안 · ← → 자막 이동 · Esc 닫기")}</small>
    {audioError && <p role="alert">{t("오디오 재생 실패")}</p>}
    <div className="dialog-actions">
      <button className={!next ? "primary" : ""} disabled={!candidate} onClick={() => {
        if (candidate) onApply(p => applyEdges(p, project, caption, candidate));
      }}>{t("이 자막에만 적용")}</button>
      {next && <button className="primary" disabled={!candidate} onClick={e => {
        e.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
        if (candidate) onApply(p => applyEdges(p, project, caption, candidate), next);
      }}>{t("적용 후 다음")}<ChevronRight size={15}/></button>}
    </div>
  </>;
}
