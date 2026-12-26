import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatTime } from "../domain";
import { useI18n } from "../i18n";
import { visibleTimelineWords, type WordTrack } from "../timelineWords";
import { densityTile } from "../timelineDensity";

/** Keep word hit targets tied to the visible tile even for long recordings. */
export function TimelineWords({ track, duration, time, selected, onWord }: {
  track: WordTrack; duration: number; time: number; selected: string | null;
  onWord: (time: number, id: string) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ start: 0, end: 0, width: 0, duration: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    const scroller = element?.closest<HTMLElement>(".timeline-scroll");
    if (!element || !scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      if (!rect.width) return;
      const left = scroller.getBoundingClientRect().left + scroller.clientLeft - rect.left;
      const right = left + scroller.clientWidth;
      setView(previous => {
        // Keep the hit targets mounted while the viewport stays in the buffered tile.
        if (previous.duration === duration && previous.width === rect.width && previous.start <= Math.max(0, left) / rect.width * duration &&
            previous.end >= Math.min(rect.width, right) / rect.width * duration) return previous;
        const tile = densityTile(rect.width, left, right, 1, 192);
        return { start: tile.left / rect.width * duration, end: (tile.left + tile.cssWidth) / rect.width * duration, width: rect.width, duration };
      });
    };
    const refresh = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(refresh);
    observer.observe(element);
    observer.observe(scroller);
    scroller.addEventListener("scroll", refresh, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener("scroll", refresh);
    };
  }, [duration]);
  const words = useMemo(() => visibleTimelineWords(track, view.start, view.end), [track, view]);
  const active = words.findIndex(w => w.captionId === selected && time >= w.start && time < w.end);
  const activate = useRef(onWord);
  useLayoutEffect(() => { activate.current = onWord; }, [onWord]);
  const buttons = useMemo(() => words.length > 1000 ? <span className="timeline-more-zoom">{t("단어를 보려면 더 확대하세요.")}</span> :
      words.map((word, index) => {
        const px = (word.end - word.start) / duration * view.width;
        const label = `${word.text} · ${formatTime(word.start)} – ${formatTime(word.end)}`;
        return <button type="button" className="timeline-word" key={`${word.captionId}:${word.index}`}
          title={label} aria-label={label} aria-current={active === index ? "time" : undefined}
          tabIndex={index === Math.max(active, 0) ? 0 : -1}
          style={{ left: `${word.start / duration * 100}%`, width: `${(word.end - word.start) / duration * 100}%` }}
          onClick={event => { event.stopPropagation(); activate.current(word.start, word.captionId); }}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.stopPropagation();
            event.preventDefault();
            const neighbor = event.key === "ArrowLeft" ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling;
            if (neighbor instanceof HTMLElement) neighbor.focus();
          }}>{px >= 12 ? word.text : null}</button>;
      }), [words, view.width, duration, active, t]);
  return <div ref={ref} className="timeline-word-track">{buttons}</div>;
}
