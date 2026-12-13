import { useEffect, useState, type RefObject } from "react";

/** Native timeupdate can skip short words. Keep this clock local to live views. */
export function useMediaClock(videoRef: RefObject<HTMLVideoElement | null>, time: number, enabled: boolean) {
  const [sample, setSample] = useState(time);
  useEffect(() => {
    if (!enabled) return;
    let frame: number, previous = -Infinity;
    const tick = (now: number) => {
      const media = videoRef.current;
      if (media && now - previous >= 30) {
        previous = now;
        setSample(media.currentTime);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [enabled, videoRef]);
  return enabled ? sample : time;
}
