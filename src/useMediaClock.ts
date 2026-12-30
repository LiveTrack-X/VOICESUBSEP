import { useLayoutEffect, useRef, useState, type RefObject } from "react";

type Listener = (currentTime: number) => void;
type Clock = { listeners:Set<Listener>; frame:number };
const clocks = new WeakMap<HTMLVideoElement, Clock>();

/** One media-time read per frame across the overlay, word rows and playhead. */
export function observeMediaClock(media:HTMLVideoElement, listener:Listener) {
  let clock = clocks.get(media);
  if (!clock) {
    const group:Clock = { listeners:new Set(), frame:0 };
    let previous = -Infinity, lastTime = -1;
    const tick = (now:number) => {
      if (now - previous >= 30) {
        previous = now;
        const current = media.currentTime;
        if (current !== lastTime) {
          lastTime = current;
          for (const notify of group.listeners) notify(current);
        }
      }
      if (group.listeners.size) group.frame = requestAnimationFrame(tick);
    };
    group.frame = requestAnimationFrame(tick);
    clocks.set(media, group);
    clock = group;
  }
  const group = clock;
  group.listeners.add(listener);
  return () => {
    group.listeners.delete(listener);
    if (!group.listeners.size && clocks.get(media) === group) {
      cancelAnimationFrame(group.frame);
      clocks.delete(media);
    }
  };
}

/** Native timeupdate can skip short words. Only update React at visible changes. */
export function useMediaClock(videoRef: RefObject<HTMLVideoElement | null> | undefined, time:number,
  enabled:boolean, sameFrame?: (from:number,to:number)=>boolean) {
  const [sample,setSample] = useState<number | null>(null);
  const compare = useRef(sameFrame);
  useLayoutEffect(() => { compare.current = sameFrame; });
  useLayoutEffect(() => {
    const media = videoRef?.current;
    if (!enabled || !media) {
      setSample(null);
      return;
    }
    let last = media.currentTime;
    setSample(last);
    return observeMediaClock(media, current => {
      if (last === current || compare.current?.(last,current)) return;
      last = current;
      setSample(current);
    });
  }, [enabled, videoRef]);
  return enabled ? sample ?? time : time;
}
