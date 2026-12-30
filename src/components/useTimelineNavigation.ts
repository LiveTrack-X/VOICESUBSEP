import { overviewWindow } from "../timelineViewport";
import { useLayoutEffect, useRef, useState } from "react";
import { captureTimelineZoomAnchor, clampTimelineZoom, maximumZoom, timelineScale, timelineZoomScrollLeft, type TimelineZoomAnchor } from "../timelineZoom";
import { recordTiming } from "../diagnostics";

export function useTimelineNavigation(projectId: string, duration: number, time: number, collapsed: boolean, playing: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [scale, setScale] = useState({ ratio: 1, seconds: 0 });
  const [follow, setFollow] = useState(false);
  const pending = useRef<TimelineZoomAnchor | null>(null);
  const programmatic = useRef<number | null>(null);
  const limit = maximumZoom(duration, width);
  const zoom = scale.seconds ? timelineScale(duration, width, scale.seconds) : clampTimelineZoom(scale.ratio, limit);
  const latest = useRef({ time, playing, zoom });
  useLayoutEffect(() => { latest.current = { time, playing, zoom }; });

  function geometry() {
    const el = scrollRef.current, ruler = rulerRef.current;
    if (!el || !ruler || !el.clientWidth) return null;
    const rect = ruler.getBoundingClientRect();
    return { scrollLeft: el.scrollLeft, viewportWidth: el.clientWidth, scrollWidth: el.scrollWidth,
      trackLeft: rect.left - el.getBoundingClientRect().left - el.clientLeft + el.scrollLeft, trackWidth: rect.width, duration };
  }
  function place(anchor: TimelineZoomAnchor) {
    const g = geometry(), el = scrollRef.current;
    if (!g || !el) return;
    el.scrollLeft = timelineZoomScrollLeft(anchor, g);
    programmatic.current = el.scrollLeft;
  }
  function center(seconds: number) {
    place({time: seconds, viewportX: (scrollRef.current?.clientWidth ?? width) / 2});
  }
  function changeZoom(ratio: number, seconds = 0, pointer?: number, target?: number) {
    const g = geometry();
    if (g) {
      pending.current = target !== undefined ? {time: target, viewportX: g.viewportWidth / 2}
        : pointer === undefined ? captureTimelineZoomAnchor(g, latest.current.time)
        : {time: (g.scrollLeft + pointer - g.trackLeft) / g.trackWidth * duration, viewportX: pointer};
    }
    setScale({ratio: clampTimelineZoom(ratio, limit), seconds});
    if (pointer !== undefined || target !== undefined) setFollow(false);
  }
  useLayoutEffect(() => {
    pending.current = null;
    setScale({ratio: 1, seconds: 0});
    setFollow(false);
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [projectId]);
  useLayoutEffect(() => {
    if (pending.current) place(pending.current);
    pending.current = null;
  }, [scale, zoom]);
  useLayoutEffect(() => {
    if (collapsed || !follow || zoom <= 1) return;
    const g = geometry();
    if (!g) return;
    const x = g.trackLeft + time / duration * g.trackWidth - g.scrollLeft;
    if (x < 0 || x > g.viewportWidth * .92) place({time, viewportX: g.viewportWidth * .18});
  }, [follow, collapsed, time, zoom, duration]);

  useLayoutEffect(() => {
    const el = scrollRef.current, ruler = rulerRef.current;
    if (!el || !ruler || collapsed) return;
    let frame = 0, previousX = el.scrollLeft, timer = 0, last = 0;
    const intervals: number[] = [];
    function summarize() {
      if (intervals.length >= 5) {
        intervals.sort((a,b) => a-b);
        recordTiming("scroll", { samples: intervals.length, p95Ms: intervals[Math.floor(intervals.length * .95)],
          maxMs: intervals.at(-1)!, playing: Number(latest.current.playing), seconds: duration / latest.current.zoom,
          wordButtons: el!.querySelectorAll(".timeline-word").length });
      }
      intervals.length = 0;
      last = 0;
    }
    let measured: ReturnType<typeof geometry> = null, overviewWidth = 0;
    function measure() {
      measured = geometry();
      overviewWidth = rangeRef.current?.parentElement?.clientWidth ?? 0;
      update();
    }
    function update() {
      frame = 0;
      const g = measured, range = rangeRef.current;
      if (!g || !range || !g.trackWidth || !el) return;
      const offset = el.scrollLeft;
      const start = Math.max(0, (offset - g.trackLeft) / g.trackWidth);
      const end = Math.min(1, (offset + g.viewportWidth - g.trackLeft) / g.trackWidth);
      const window = overviewWindow(start, end, overviewWidth);
      const width = window.width.toFixed(3) + "px";
      if (range.style.width !== width) range.style.width = width;
      range.style.transform = `translateX(${window.x}px)`;
      const value = String(Math.round((start + end) / 2 * duration));
      if (range.parentElement?.getAttribute("aria-valuenow") !== value) range.parentElement?.setAttribute("aria-valuenow", value);
    }
    function scroll() {
      if (!el || el.scrollLeft === previousX) return;
      previousX = el.scrollLeft;
      if (programmatic.current !== previousX) setFollow(false);
      programmatic.current = null;
      if (frame) return;
      frame = requestAnimationFrame(now => {
        if (last) intervals.push(now-last);
        last = now;
        window.clearTimeout(timer);
        timer = window.setTimeout(summarize, 300);
        if (intervals.length >= 600) summarize();
        update();
      });
    }
    function wheel(e: WheelEvent) {
      if (!el) return;
      if (e.ctrlKey && e.deltaY) {
        e.preventDefault();
        const x = e.clientX - el.getBoundingClientRect().left;
        changeZoom(latest.current.zoom * (e.deltaY < 0 ? 1.5 : 1 / 1.5), 0, x);
      } else if (e.shiftKey && e.deltaY && !e.deltaX) {
        e.preventDefault();
        el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      }
    }
    const observer = new ResizeObserver(() => { if (el.clientWidth) setWidth(el.clientWidth); measure(); });
    observer.observe(el);
    observer.observe(ruler);
    if (rangeRef.current?.parentElement) observer.observe(rangeRef.current.parentElement);
    el.addEventListener("scroll", scroll, {passive:true});
    el.addEventListener("wheel", wheel, {passive:false});
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", scroll);
      el.removeEventListener("wheel", wheel);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [collapsed, duration, limit, projectId]);
  return {scrollRef, rulerRef, rangeRef, follow, setFollow, center, changeZoom, zoom, limit, width,
    seconds: scale.seconds && scale.seconds < duration && duration / scale.seconds <= limit ? scale.seconds : 0};
}
