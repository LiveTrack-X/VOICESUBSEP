import { useLayoutEffect, useRef, useState } from "react";
import { formatTime } from "../domain";
import { useI18n } from "../i18n";
import { timelineRulerTicks } from "../timelineZoom";

export function TimelineRuler({duration, preview}: {duration: number; preview: (time: number) => void}) {
  const {t} = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [ticks, setTicks] = useState<ReturnType<typeof timelineRulerTicks>>([]);
  useLayoutEffect(() => {
    const element = ref.current, scroller = element?.closest(".timeline-scroll");
    if (!element || !scroller) return;
    let frame = 0, previous = "";
    const measure = () => {
      frame = 0;
      const track = element.getBoundingClientRect();
      if (!track.width) return;
      const left = Math.floor((scroller.getBoundingClientRect().left - track.left) / 128) * 128;
      const key = [left, track.width, scroller.clientWidth].join("/");
      if (key === previous) return;
      previous = key;
      setTicks(timelineRulerTicks(duration, 1, {left, width: scroller.clientWidth + 128, track: track.width}));
    };
    const refresh = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const obs = new ResizeObserver(refresh);
    obs.observe(element);
    obs.observe(scroller);
    scroller.addEventListener("scroll", refresh);
    measure();
    return () => { obs.disconnect(); cancelAnimationFrame(frame); scroller.removeEventListener("scroll", refresh); };
  }, [duration]);
  return <div ref={ref} style={{position:"absolute",inset:0}}>{ticks.map(tick =>
    <button key={tick.time} style={{left:tick.left+"%"}}
      aria-label={t("{time}부터 재생",{time:formatTime(tick.time)})}
      onClick={event => { event.stopPropagation(); preview(tick.time); }}>{tick.label}</button>)}</div>;
}
