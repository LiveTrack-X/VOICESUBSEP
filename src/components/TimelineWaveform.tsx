import { useLayoutEffect, useRef } from "react";
import { ApiError, request, type MediaInfo } from "../api";
import { useI18n } from "../i18n";
import type { DensityTile } from "../timelineDensity";
import { observeTimelineTile } from "../timelineViewport";
import { waveformRequests, waveKey, type WaveTile } from "../waveformTiles";
import { recordTiming } from "../diagnostics";

export type Wave = { start?:number; peaks:{values:number[];secondsPerPoint:number}; duration:number };

export function TimelineWaveform({media, track, duration, preview, onError, cache}: {
  cache: Map<string, Wave>;
  media: MediaInfo; track: number; duration: number;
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
    // Requests belong to this mount. Completed tiles belong to the verified
    // media and track, so hiding the lane only cancels pending work.
    const lifetime = new AbortController();
    const pending = new Set<boolean>();
    let timer = 0, wanted:WaveTile[] = [], retries = 0;
    let current: DensityTile | null = null;
    const draw = (tile: DensityTile) => {
      current = tile;
      const units = duration / tile.trackWidth;
      const start = tile.left * units, end = Math.min(media.duration, (tile.left + tile.cssWidth) * units);
      canvas.style.left = tile.left + "px";
      canvas.style.width = tile.cssWidth + "px";
      if (canvas.width !== tile.width) canvas.width = tile.width;
      if (canvas.height !== Math.round(32 * tile.dpr)) canvas.height = Math.round(32 * tile.dpr);
      context.clearRect(0,0,canvas.width,canvas.height);
      context.fillStyle = getComputedStyle(canvas).color;
      wanted = waveformRequests(start, end, units * scroller.clientWidth, media.duration);
      const overview = cache.get("0/0");
      const tiles = wanted.map(k => ({...k, wave:cache.get(waveKey(k))})).sort((a,b)=>a.start-b.start);
      let currentTile = 0;
      for (let x=0; x<canvas.width; x++) {
        const pos = start + x * units / tile.dpr;
        if (pos >= end) break;
        while (currentTile + 1 < tiles.length && tiles[currentTile + 1].start <= pos) ++currentTile;
        const wave = tiles[currentTile]?.wave ?? overview;
        if (!wave) continue;
        const {values, secondsPerPoint} = wave.peaks;
        const index = (pos - (wave.start ?? 0)) / secondsPerPoint;
        let peak = 0;
        const stop = Math.min(values.length, Math.ceil(index + units / tile.dpr / secondsPerPoint));
        for (let i=Math.max(0,Math.floor(index)); i<stop; i++) peak = Math.max(peak, values[i]);
        const h = Math.max(1, Math.round(peak * 15 * tile.dpr));
        context.fillRect(x, canvas.height/2-h, 1, h*2);
      }
      lane.setAttribute("aria-busy", String(wanted.some(k=>!cache.has(waveKey(k)))));
    };
    const load = async () => {
      const next = wanted.find(k=>!cache.has(waveKey(k)));
      if (!next || pending.has(!next.size) || lifetime.signal.aborted) return;
      pending.add(!next.size);
      const key = waveKey(next);
      const range = !next.size ? "&points=2000" : "&viewport=true&points=" + (next.size===30 ? 4000 : 2000)
        + "&start=" + next.start + "&end=" + Math.min(media.duration,next.start + next.size);
      const started = performance.now();
      try {
        const wave = await request<Wave>("/api/media/"+media.id+"/waveform?audioTrack="+track+range, {
          signal: AbortSignal.any([lifetime.signal,AbortSignal.timeout(!next.size ? 200000 : 35000)])
        });
        if (lifetime.signal.aborted) return;
        recordTiming("waveform", {detail:Number(!!next.size), waitMs:performance.now()-started});
        cache.set(key,wave);
        if (cache.size > 12) {
          const obsolete = [...cache.keys()].find(k=>k!=="0/0" && !wanted.some(w=>waveKey(w)===k));
          if (obsolete !== undefined) cache.delete(obsolete);
        }
        retries = 0;
        if (current && wanted.some(w=>waveKey(w)===key)) draw(current);
      } catch (e) {
        if (lifetime.signal.aborted) return;
        if (wanted.some(w=>waveKey(w)===key) && !(e instanceof ApiError && e.status===429 && ++retries <= 4)) {
          lane.setAttribute("aria-busy","false");
          error.current((e as Error).message);
          return;
        }
      } finally { pending.delete(!next.size); }
      window.clearTimeout(timer);
      timer = window.setTimeout(load, retries ? 500 : 160);
    };
    const postpone = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 180);
    };
    const stop = observeTimelineTile(lane, tile => {draw(tile); postpone();});
    scroller.addEventListener("scroll", postpone, {passive:true});
    return () => {
      stop?.();
      scroller.removeEventListener("scroll", postpone);
      lifetime.abort();
      window.clearTimeout(timer);
    };
  }, [track,media,duration,cache]);
  return <div className="timeline-lane waveform-lane">
    <div className="lane-label">{t("오디오 파형")}</div>
    <div className="lane-track" onClick={event=>{
      const box=event.currentTarget.getBoundingClientRect();
      preview(Math.max(0,Math.min(1,(event.clientX-box.left)/box.width))*duration);
    }}>
      <canvas ref={ref} aria-label={t("오디오 파형")}/>
    </div>
  </div>;
}
