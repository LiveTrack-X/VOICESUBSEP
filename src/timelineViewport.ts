import { densityTile, type DensityTile } from "./timelineDensity";
import type { WordTrack } from "./timelineWords";

type Words = WordTrack["words"];

export function tileCovers(tile: DensityTile | null, width: number, left: number, right: number, dpr: number) {
  return !!tile && tile.trackWidth === width && tile.dpr === dpr &&
    tile.left <= Math.max(0, left) && tile.left + tile.cssWidth >= Math.min(width, right);
}

export function overviewWindow(start: number, end: number, container: number) {
  const width = Math.min(container, Math.max(4, (end - start) * container));
  const x = Math.max(0, Math.min(container - width, (start + end) * container / 2 - width / 2));
  return { x, width };
}

export function compactWordLane(words: Words, pixelsPerSecond: number) {
  if (words.length <= 128) return false;
  // A few held syllables must not turn an entire dense track back into
  // hundreds of controls. Keep a bounded set of wide words as text labels.
  const limit = Math.min(64, Math.floor(words.length / 4));
  let wide = 0;
  for (const word of words) {
    if ((word.end - word.start) * pixelsPerSecond >= 12 && ++wide > limit) return false;
  }
  return true;
}

/** Match the topmost word at a point, including an earlier long word after an overlap. */
export function wordAtOffset(words: Words, time: number) {
  let low = 0, high = words.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (words[mid].start <= time) low = mid + 1;
    else high = mid;
  }
  for (let i = low - 1; i >= 0 && words[i].latestEnd > time; --i) {
    if (words[i].end > time) return i;
  }
  return -1;
}

type Listener = (scrollLeft: number, resized: boolean) => void;
type ScrollGroup = { listeners: Set<Listener>; dispose: () => void };
const groups = new WeakMap<HTMLElement, ScrollGroup>();

/** All lanes share one passive listener, one scrollLeft read and at most one
 * animation frame per scroll. Measure the invariant track origin only on resize. */
function scrollGroup(scroller: HTMLElement): ScrollGroup {
  const existing = groups.get(scroller);
  if (existing) return existing;
  const listeners = new Set<Listener>();
  let frame = 0, last = scroller.scrollLeft, dirty = false;
  const refresh = () => {
    frame = 0;
    const x = scroller.scrollLeft;
    if (!dirty && x === last) return;
    last = x;
    for (const notify of listeners) notify(x, dirty);
    dirty = false;
  };
  const scroll = () => { if (!frame) frame = requestAnimationFrame(refresh); };
  const resize = () => { dirty = true; scroll(); };
  let query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const density = () => {
    query.removeEventListener("change", density);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", density);
    resize();
  };
  scroller.addEventListener("scroll", scroll, { passive: true });
  window.addEventListener("resize", resize);
  query.addEventListener("change", density);
  const group = { listeners, dispose: () => {
    scroller.removeEventListener("scroll", scroll);
    window.removeEventListener("resize", resize);
    query.removeEventListener("change", density);
    cancelAnimationFrame(frame);
    groups.delete(scroller);
  } };
  groups.set(scroller, group);
  return group;
}

export function observeTimelineTile(track: HTMLElement, paint: (tile: DensityTile) => void) {
  const scroller = track.closest<HTMLElement>(".timeline-scroll");
  if (!scroller) return;
  const group = scrollGroup(scroller);
  let tile: DensityTile | null = null;
  let origin = 0, width = 0, visible = 0;
  const update: Listener = (x, resized) => {
    if (resized) {
      const bounds = track.getBoundingClientRect();
      origin = bounds.left - scroller.getBoundingClientRect().left - scroller.clientLeft + x;
      width = bounds.width;
      const nextVisible = scroller.clientWidth;
      if (visible !== nextVisible) tile = null;
      visible = nextVisible;
    }
    if (width <= 0 || visible <= 0) return;
    const left = x - origin, right = left + visible;
    if (tileCovers(tile, width, left, right, window.devicePixelRatio)) return;
    tile = densityTile(width, left, right, window.devicePixelRatio, 192);
    paint(tile);
  };
  const measure = () => update(scroller.scrollLeft, true);
  const observer = new ResizeObserver(measure);
  observer.observe(track);
  observer.observe(scroller);
  group.listeners.add(update);
  measure();
  return () => {
    observer.disconnect();
    group.listeners.delete(update);
    if (!group.listeners.size) group.dispose();
  };
}
