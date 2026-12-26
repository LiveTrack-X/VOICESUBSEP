import { useLayoutEffect, useRef } from "react";
import { ApiError, request, type MediaInfo } from "../api";
import { useI18n } from "../i18n";
import { densityTile } from "../timelineDensity";
import { recordTiming } from "../diagnostics";

type Wave = { start?:number; peaks:{values:number[];secondsPerPoint:number}; duration:number };
const TILE = 30;

export function TimelineWaveform({media, track, time, duration, preview, onError}: {
  media: MediaInfo; track: number; time: number; duration: number;
  preview: (time:number)=>void; onError: (message:string)=>void;
}) {
  const {t} = useI18n();
  const ref = useRef<HTMLCanvasElement>(null);
  const error = useRef(onError);
  useLayoutEffect(() => { error.current = onError; });
  useLayoutEffect(() => {
    const canvas = ref.current, lane = canvas?.parentElement, scroller = lane?.closest(".timeline-scroll");
    if (!canvas || !lane || !scroller) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    // Per media + audio track. A separate slot for the overview lets a user zoom
    // into a four-hour clip while the first full scan is still running.
    const cache = new Map<number, Wave>();
    const lifetime = new AbortController();
    const pending = new Set<boolean>();
    let frame = 0, timer = 0, wanted:number[] = [], retries = 0;
    let painted: ReturnType<typeof densityTile> | null = null;
    const draw = () => {
      frame = 0;
      const rect = lane.getBoundingClientRect(), viewport = scroller.getBoundingClientRect();
      if (!rect.width) return;
      const left = viewport.left - rect.left, right = viewport.right - rect.left;
      if (painted && painted.dpr === window.devicePixelRatio && painted.trackWidth === rect.width &&
          painted.left <= Math.max(0,left) && painted.left + painted.cssWidth >= Math.min(rect.width,right)) return;
      const tile = densityTile(rect.width, left, right, window.devicePixelRatio, 192);
      painted = tile;
      const units = duration / rect.width;
      const start = tile.left * units, end = Math.min(media.duration, (tile.left + tile.cssWidth) * units);
      canvas.style.left = tile.left + "px";
      canvas.style.width = tile.cssWidth + "px";
      if (canvas.width !== tile.width) canvas.width = tile.width;
      if (canvas.height !== Math.round(32 * tile.dpr)) canvas.height = Math.round(32 * tile.dpr);
      context.clearRect(0,0,canvas.width,canvas.height);
      context.fillStyle = getComputedStyle(canvas).color;
      const detailed = media.duration > TILE && units * scroller.clientWidth <= 65;
      wanted = [];
      if (detailed) {
        for (let key = Math.floor(start / TILE) * TILE; key < end - .001; key += TILE) wanted.push(key);
        const center = (start + end) / 2;
        wanted.sort((a,b)=>Math.abs(a+TILE/2-center)-Math.abs(b+TILE/2-center));
      } else wanted.push(-1);
      const overview = cache.get(-1);
      for (let x=0; x<canvas.width; x++) {
        const pos = start + x * units / tile.dpr;
        if (pos >= end) break;
        const wave = detailed ? cache.get(Math.floor(pos/TILE)*TILE) ?? overview : overview;
        if (!wave) continue;
        const {values, secondsPerPoint} = wave.peaks;
        const index = (pos - (wave.start ?? 0)) / secondsPerPoint;
        let peak = 0;
        const stop = Math.min(values.length, Math.ceil(index + units / tile.dpr / secondsPerPoint));
        for (let i=Math.max(0,Math.floor(index)); i<stop; i++) peak = Math.max(peak, values[i]);
        const h = Math.max(1, Math.round(peak * 15 * tile.dpr));
        context.fillRect(x, canvas.height/2-h, 1, h*2);
      }
      lane.setAttribute("aria-busy", String(wanted.some(k=>!cache.has(k))));
    };
    const load = async () => {
      const key = wanted.find(k=>!cache.has(k));
      if (key === undefined || pending.has(key < 0) || lifetime.signal.aborted) return;
      pending.add(key < 0);
      const range = key < 0 ? "&points=2000" : "&viewport=true&points=4000&start="+key+"&end="+Math.min(media.duration,key+TILE);
      const started = performance.now();
      try {
        const wave = await request<Wave>("/api/media/"+media.id+"/waveform?audioTrack="+track+range, {
          signal: AbortSignal.any([lifetime.signal,AbortSignal.timeout(key < 0 ? 200000 : 35000)])
        });
        if (lifetime.signal.aborted) return;
        recordTiming("waveform", {detail:Number(key>=0), waitMs:performance.now()-started});
        cache.set(key,wave);
        if (cache.size > 12) {
          const obsolete = [...cache.keys()].find(k=>k>=0 && !wanted.includes(k));
          if (obsolete !== undefined) cache.delete(obsolete);
        }
        retries = 0;
        painted = null;
        if (!frame) draw();
      } catch (e) {
        if (lifetime.signal.aborted) return;
        if (wanted.includes(key) && !(e instanceof ApiError && e.status===429 && ++retries <= 4)) {
          lane.setAttribute("aria-busy","false");
          error.current((e as Error).message);
          return;
        }
      } finally { pending.delete(key < 0); }
      window.clearTimeout(timer);
      timer = window.setTimeout(load, retries ? 500 : 160);
    };
    const refresh = () => {
      if (!frame) frame = requestAnimationFrame(draw);
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 160);
    };
    const observer = new ResizeObserver(() => { painted = null; refresh(); });
    observer.observe(lane);
    observer.observe(scroller);
    scroller.addEventListener("scroll", refresh, {passive:true});
    refresh();
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", refresh);
      lifetime.abort();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [track,media,duration]);
  return <div className="timeline-lane waveform-lane">
    <div className="lane-label">{t("오디오 파형")}</div>
    <div className="lane-track" onClick={event=>{
      const box=event.currentTarget.getBoundingClientRect();
      preview(Math.max(0,Math.min(1,(event.clientX-box.left)/box.width))*duration);
    }}>
      <canvas ref={ref} aria-label={t("오디오 파형")}/>
      <span className="playhead" style={{left:time/duration*100+"%"}}/>
    </div>
  </div>;
}
