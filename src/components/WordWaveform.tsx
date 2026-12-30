import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useMediaClock } from "../useMediaClock";
import { AudioLines } from "lucide-react";
import { ApiError, request, uploadMedia, type MediaInfo } from "../api";
import { formatTime, type Caption } from "../domain";
import { useI18n } from "../i18n";
import { isDesktopMediaSource, type MediaSource } from "../mediaSource";
import { waveformPath } from "../timelineEditing";
import { alignedWords } from "../wordTiming";
import "./word-waveform.css";

type Props = {
  caption: Caption;
  first: number;
  last: number;
  time: number;
  videoRef?: RefObject<HTMLVideoElement|null>;
  playing?: boolean;
  file: MediaSource | null;
  onRetime: (index: number, start: number, end: number) => void;
  onSeek: (time: number) => void;
};
type Edge = "start" | "end";
type Wave = {
  start: number;
  duration: number;
  peaks: { values: number[]; secondsPerPoint: number };
};
type Drag = {
  caption: Caption; index: number; edge: Edge; id: number;
  x: number; width: number; next: number;
};

// A raw browser File may require a full media import. Once enabled for that
// file, changing the selected cue can reuse the existing local media cache.
const enabledFiles = new WeakSet<MediaSource>();

function useWordWave(file: MediaSource | null, start: number, end: number) {
  const [loaded, setLoaded] = useState<{ file: MediaSource; media: MediaInfo } | null>(null);
  const [track, setTrack] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<{ url: string; path: string } | null>(null);
  const enabled = !!file && (isDesktopMediaSource(file) || enabledFiles.has(file));
  const media = loaded?.file === file ? loaded.media : null;
  const selected = media?.audioTracks.find(item => item.index === track) ?? media?.audioTracks[0];
  const url = media && selected && start >= 0 && end <= media.duration
    ? `/api/media/${media.id}/waveform?audioTrack=${selected.index}&points=800&start=${start}&end=${end}`
    : null;

  useEffect(() => { setTrack(undefined); }, [file]);
  useEffect(() => {
    setLoaded(null);
    setFailed(false);
    if (!file || !enabled) return;
    let current = true;
    uploadMedia(file).then(info => {
      if (current) setLoaded({ file, media: info });
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [file, enabled, attempt]);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    setFailed(false);
    setResult(null);
    async function load(path: string, retry: boolean) {
      try {
        const wave = await request<Wave>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]) });
        if (controller.signal.aborted) return;
        // An older local server can ignore window parameters and return the
        // whole recording. Never stretch that response to the selected cue.
        if (wave.start !== start || Math.abs(wave.duration - (end - start)) > 0.000001)
          throw new Error("Unexpected waveform time range");
        setResult({ url: path, path: waveformPath(wave.peaks.values, wave.peaks.secondsPerPoint, wave.duration) });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (retry && error instanceof ApiError && error.status === 429) {
          timer = window.setTimeout(() => void load(path, false), 450);
        } else setFailed(true);
      }
    }
    let timer = window.setTimeout(() => void load(url, true), 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [url, start, end]);

  function enable() {
    if (!file) return;
    enabledFiles.add(file);
    setAttempt(value => value + 1);
  }
  return {
    enabled, enable, failed: failed || (!!media && !url),
    tracks: media?.audioTracks ?? [], track: selected?.index, setTrack,
    path: result?.url === url ? result.path : null,
  };
}

function WavePlayhead({videoRef,playing,time,from,to}:Pick<Props,"videoRef"|"playing"|"time"> & {from:number;to:number}) {
  const outside = (t:number)=>t<from || t>to;
  const now = useMediaClock(videoRef, time, !!playing, (a,b)=>outside(a) && outside(b));
  return outside(now) ? null : <span className="word-wave-now" style={{left:((now-from)*100/(to-from))+"%"}}/>;
}

export function WordWaveform({ caption, first, last, time, file, onRetime, onSeek, videoRef, playing }: Props) {
  const { t } = useI18n();
  const words = useMemo(() => alignedWords(caption), [caption]);
  const left = words?.[first];
  const right = words?.[last];
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Drag | null>(null);
  // For exceptionally long merged cues, keep single-word drags precise by
  // showing only the immediate neighbourhood of the selection.
  const zoom = left && right && caption.end - caption.start > 12;
  const margin = zoom ? Math.max(0, Math.min(2, (30 - (right.end - left.start)) / 2)) : 0;
  const from = zoom ? Math.max(caption.start, left.start - margin) : caption.start;
  const to = zoom ? Math.min(caption.end, right.end + margin) : caption.end;
  const duration = to - from;
  const inRange = duration >= 0.001 - 1e-9 && duration <= 30 + 1e-9;
  const wave = useWordWave(left && right && first <= last && inRange ? file : null, from, to);
  if (!words || !left || !right || first > last) return null;
  const active = draft?.caption === caption && first === last && draft.index === first ? draft : null;
  const start = active?.edge === "start" ? active.next : left.start;
  const end = active?.edge === "end" ? active.next : right.end;
  const percent = (at: number) => `${(at - from) * 100 / duration}%`;

  const handle = (edge: Edge) => {
    const min = edge === "start" ? Math.max(from, words[first - 1]?.end ?? caption.start) : Math.min(left.end, left.start + .001);
    const max = edge === "end" ? Math.min(to, words[first + 1]?.start ?? caption.end) : Math.max(left.start, left.end - .001);
    const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value * 1000) / 1000));
    const value = edge === "start" ? start : end;
    const commit = (next: number) => {
      if (next !== left[edge]) onRetime(first, edge === "start" ? next : left.start, edge === "end" ? next : left.end);
    };
    function cancel() { drag.current = null; setDraft(null); }
    return <button type="button" className={`word-wave-handle at-${edge}`} role="slider" data-word-boundary="true"
      aria-label={t(edge === "start" ? "단어 시작 조절" : "단어 끝 조절")}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={formatTime(value)}
      title={t("드래그로 조절 · 방향키 0.01초 · Shift + 방향키 0.1초")}
      style={{ left: percent(value) }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || !track.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { caption, index: first, edge, id: event.pointerId, x: event.clientX,
          width: Math.max(1, track.current.getBoundingClientRect().width), next: value };
      }}
      onPointerMove={event => {
        const state = drag.current;
        if (!state || state.id !== event.pointerId || state.caption !== caption || state.index !== first) return;
        const next = clamp(left[edge] + (event.clientX - state.x) * duration / state.width);
        drag.current = { ...state, next };
        setDraft(drag.current);
      }}
      onPointerUp={event => {
        const state = drag.current;
        cancel();
        if (state?.id === event.pointerId && state.caption === caption && state.index === first) commit(state.next);
      }}
      onLostPointerCapture={cancel} onPointerCancel={cancel}
      onKeyDown={event => {
        if (event.key === "Escape" && drag.current) { event.stopPropagation(); cancel(); return; }
        const step = event.shiftKey ? .1 : .01;
        const stops: Record<string, number> = {
          Home: min, End: max, ArrowLeft: value - step, ArrowDown: value - step,
          ArrowRight: value + step, ArrowUp: value + step,
        };
        if (!Object.hasOwn(stops, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!drag.current) commit(clamp(stops[event.key]));
      }}
    />;
  };

  return <div className="word-wave">
    <div ref={track} className="word-wave-track">
      <button type="button" className="word-wave-seek" aria-label={t("파형에서 재생 위치 이동")}
        disabled={!file} onClick={event => {
          const box = event.currentTarget.getBoundingClientRect();
          onSeek(event.detail ? from + duration * Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) : start);
        }}>
        {wave.path && <svg viewBox="0 0 1000 32" preserveAspectRatio="none" aria-hidden="true"><path d={wave.path}/></svg>}
      </button>
      <span className="word-wave-region" style={{ left: percent(start), width: `${(end - start) * 100 / duration}%` }} />
      <WavePlayhead videoRef={videoRef} playing={playing} time={time} from={from} to={to}/>
      {first === last && <>{handle("start")}{handle("end")}</>}
    </div>
    <div className="word-wave-footer">
      <span className="word-wave-time">{formatTime(start)} – {formatTime(end)}</span>
      {wave.tracks.length > 1 && <select value={wave.track} onChange={event => wave.setTrack(Number(event.target.value))}
        aria-label={t("단어 파형 오디오 트랙")}>
        {wave.tracks.map(item => <option key={item.index} value={item.index}>{item.label}</option>)}
      </select>}
      {file && duration > 30 + 1e-9 && <span>{t("30초 이내로 선택하면 파형을 볼 수 있습니다.")}</span>}
      {file && inRange && (!wave.enabled || wave.failed
        ? <button type="button" onClick={wave.enable}><AudioLines size={14}/>{t(wave.failed ? "파형 다시 불러오기" : "단어 파형 불러오기")}</button>
        : !wave.path && <span role="status">{t("파형 준비 중")}</span>)}
    </div>
  </div>;
}
