import { observeTimelineTile } from "../timelineViewport";
import { useLayoutEffect, useRef, useState } from "react";
import { formatTime } from "../domain";
import { useI18n } from "../i18n";
import { timelineRulerTicks } from "../timelineZoom";

export function TimelineRuler({duration, preview}: {duration: number; preview: (time: number) => void}) {
  const {t} = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [ticks, setTicks] = useState<ReturnType<typeof timelineRulerTicks>>([]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeTimelineTile(element, tile => {
      setTicks(timelineRulerTicks(duration, 1, {left:tile.left, width:tile.cssWidth, track:tile.trackWidth}));
    });
  }, [duration]);
  return <div ref={ref} style={{position:"absolute",inset:0}}>{ticks.map(tick =>
    <button key={tick.time} style={{left:tick.left+"%"}}
      aria-label={t("{time}부터 재생",{time:formatTime(tick.time)})}
      onClick={event => { event.stopPropagation(); preview(tick.time); }}>{tick.label}</button>)}</div>;
}
