import { useLayoutEffect, useRef, type RefObject } from "react";
import { observeMediaClock } from "../useMediaClock";

/** One composited line across the lanes. Keep native timeupdate for controls
 * and paused seeks. During playback only this marker needs intermediate frames. */
export function TimelinePlayhead({ videoRef, playing, time, duration }: {
  videoRef?: RefObject<HTMLVideoElement | null>; playing: boolean; time: number; duration: number;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const moving = playing && !!videoRef;
  useLayoutEffect(() => {
    const video = videoRef?.current, line = marker.current, rail = line?.parentElement;
    if (!moving || !video || !line || !rail) return;
    let width = 0, previous = -1;
    const paint = (seconds: number) => {
      const scale = window.devicePixelRatio || 1;
      const x = Math.round(Math.min(1, Math.max(0, seconds / duration)) * width * scale) / scale;
      if (!Number.isFinite(x) || x === previous) return;
      previous = x;
      line.style.transform = "translate3d(" + x + "px,0,0)";
    };
    const measure = () => {
      width = rail.getBoundingClientRect().width;
      paint(video.currentTime);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    measure();
    const stop = observeMediaClock(video, paint);
    return () => {
      stop();
      observer.disconnect();
      line.style.removeProperty("transform");
    };
  }, [moving, videoRef, duration]);
  return <div className="timeline-playhead-track" aria-hidden="true">
    <span ref={marker} className="playhead" style={{ left: moving ? 0 : time / duration * 100 + "%" }}/>
  </div>;
}
