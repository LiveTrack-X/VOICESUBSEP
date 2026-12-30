import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatTime } from "../domain";
import { useI18n } from "../i18n";
import { visibleTimelineWords, type WordTrack } from "../timelineWords";
import type { DensityTile } from "../timelineDensity";
import { compactWordLane, observeTimelineTile, wordAtOffset } from "../timelineViewport";

type Words = WordTrack["words"];
function wordLabel(word: Words[number]) {
  return `${word.text} · ${formatTime(word.start)} – ${formatTime(word.end)}`;
}

/** Sub-label zoom. Render a single buffered path plus one real, focusable
 * word. Hit testing uses the original floating-point clock, never rounded pixels. */
function CompactWords({words, active, tile, duration, onWord}: {
  words: Words; active: number; tile: DensityTile; duration: number;
  onWord: (time:number,id:string)=>void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [focused, setFocused] = useState<Words[number] | null>(null);
  const focusIndex = focused ? words.indexOf(focused) : -1;
  const index = focusIndex >= 0 ? focusIndex : Math.max(0, active);
  const word = words[index];
  const scale = tile.trackWidth / duration;
  const labels = useMemo(() => words.filter(w => (w.end - w.start) * scale >= 12), [words, scale]);
  const path = useMemo(() => {
    const px = tile.trackWidth / duration;
    return words.map(w => {
      const left = Math.max(0, w.start * px - tile.left);
      const right = Math.min(tile.cssWidth, w.end * px - tile.left);
      return `M${left.toFixed(2)} 0h${Math.max(.65, right - left - .5).toFixed(2)}v20H${left.toFixed(2)}Z`;
    }).join("");
  }, [tile, duration, words]);
  useLayoutEffect(() => {
    if (focused && button.current === document.activeElement) button.current?.scrollIntoView({block:"nearest",inline:"nearest"});
  }, [focused]);
  function target(event: {currentTarget: HTMLElement; clientX: number}) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return words[wordAtOffset(words, (event.clientX - bounds.left) / bounds.width * duration)];
  }
  return <div className="timeline-compact-words"
    onPointerMove={e => {
      const w = target(e);
      const label = w ? wordLabel(w) : "";
      if (e.currentTarget.title !== label) e.currentTarget.title = label;
      e.currentTarget.style.cursor = w ? "pointer" : "";
    }}
    onClick={e => {
      const w = target(e);
      if (w) {
        e.stopPropagation();
        button.current?.focus({preventScroll:true});
        setFocused(w);
        onWord(w.start, w.captionId);
      }
    }}>
    <svg aria-hidden="true" style={{left:tile.left, width:tile.cssWidth}} height="20"><path d={path}/></svg>
    {labels.map(label => label === word ? null :
      <span key={label.captionId+":"+label.index} aria-hidden="true" className="timeline-word timeline-word-label"
        style={{left:label.start/duration*100+"%",width:(label.end-label.start)/duration*100+"%"}}>{label.text}</span>)}
    <button type="button" ref={button} className="timeline-word" aria-label={wordLabel(word)} title={wordLabel(word)}
      style={{left:`${word.start/duration*100}%`,width:`${(word.end-word.start)/duration*100}%`}}
      aria-current={active === index ? "time" : undefined}
      onFocus={() => setFocused(word)} onBlur={() => setFocused(null)}
      onClick={event => {event.stopPropagation();onWord(word.start, word.captionId);}}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.stopPropagation();
        event.preventDefault();
        const next = words[index + (event.key === "ArrowLeft" ? -1 : 1)];
        if (next) setFocused(next);
      }}>{(word.end-word.start)*scale>=12 ? word.text : null}</button>
  </div>;
}

/** Keep word hit targets tied to the visible tile even for long recordings. */
export function TimelineWords({ track, duration, time, selected, onWord }: {
  track: WordTrack; duration: number; time: number; selected: string | null;
  onWord: (time: number, id: string) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [tile, setTile] = useState<DensityTile | null>(null);
  useLayoutEffect(() => {
    if (ref.current) return observeTimelineTile(ref.current, setTile);
  }, []);
  const words = useMemo(() => {
    if (!tile) return [];
    const scale = duration / tile.trackWidth;
    return visibleTimelineWords(track, tile.left * scale, (tile.left + tile.cssWidth) * scale);
  }, [track, tile, duration]);
  const width = tile?.trackWidth ?? 0;
  const compact = useMemo(() => words.length <= 4096 && compactWordLane(words, width / duration), [words, width, duration]);
  const active = selected === null || words.length > 4096 ? -1 : words.findIndex(w => w.captionId === selected && time >= w.start && time < w.end);
  const activate = useRef(onWord);
  useLayoutEffect(() => { activate.current = onWord; }, [onWord]);
  const buttons = useMemo(() => compact ? null : words.length > 1000 ? <span className="timeline-more-zoom">{t("단어를 보려면 더 확대하세요.")}</span> :
      words.map((word, index) => {
        const px = (word.end - word.start) / duration * width;
        const label = wordLabel(word);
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
      }), [compact, words, width, duration, active, t]);
  return <div ref={ref} className="timeline-word-track">{compact && tile
    ? <CompactWords words={words} tile={tile} active={active} duration={duration} onWord={onWord}/>
    : buttons}</div>;
}
