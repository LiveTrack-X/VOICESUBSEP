import { expect, it, vi } from "vitest";
import { observeMediaClock } from "./useMediaClock";
import { createPlaybackIndex, samePlaybackFrame } from "./captionPlayback";
import type { Caption } from "./domain";

it("shares one clock per video, skips stationary frames and stops on the last unsubscribe", () => {
  let next = 0, reads = 0, current = 42;
  const pending = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback:FrameRequestCallback) => {
    pending.set(++next,callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id:number) => pending.delete(id));
  const video = { get currentTime(){ ++reads; return current; } } as HTMLVideoElement;
  const tick = (now:number) => {
    expect(pending.size).toBe(1);
    const [id,fn] = [...pending][0];
    pending.delete(id);
    fn(now);
  };
  try {
    const a:number[] = [], b:number[] = [];
    const offA = observeMediaClock(video,t=>a.push(t));
    const offB = observeMediaClock(video,t=>b.push(t));
    tick(0); tick(16); tick(33);
    current = 43;
    tick(66);
    expect(reads).toBe(3);
    expect(a).toEqual([42,43]);
    expect(b).toEqual(a);
    offA();
    current = 8;
    tick(100);
    expect(a).toEqual([42,43]);
    expect(b).toEqual([42,43,8]);
    offB();
    expect(pending.size).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

it("updates overlays on exact word, gap, seek, cut and simultaneous speaker changes", () => {
  const a:Caption = { id:"a", start:0, end:5, text:"가 나", reasons:[], reviewed:false,
    speakerId:null, words:[{start:0,end:2,text:"가"},{start:2.4,end:4,text:" 나"}] };
  const b:Caption = {...a, id:"b", start:1, end:1.5, words:undefined};
  const index = createPlaybackIndex([a,b]);
  for (const [left,right] of [[0,.999],[1,1.4],[2,2.3],[4.9,4.1],[null,null]]) {
    expect(samePlaybackFrame(index,left,right)).toBe(true);
  }
  for (const [left,right] of [[.9,1],[1.4,1.5],[1.9,2],[2.3,2.4],[3,1.7],[4.99,5],[null,1]]) {
    expect(samePlaybackFrame(index,left,right)).toBe(false);
  }
});
