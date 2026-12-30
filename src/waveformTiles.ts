export type WaveTile = { start: number; size: 0 | 30 | 300 };

/** size=0 is the persistent overview. Keep the two transient resolutions in
 * separate cache slots even when their start times coincide. */
export function waveformRequests(start: number, end: number, visibleSeconds: number, duration: number): WaveTile[] {
  if (start >= end) return [];
  const size = duration > 30 && visibleSeconds <= 65 ? 30
    : duration > 600 && visibleSeconds <= 900 && visibleSeconds < duration / 2 ? 300 : 0;
  if (!size) return [{start:0, size:0}];
  const requests: WaveTile[] = [];
  for (let i = Math.floor(start / size) * size; i < end - .001; i += size) requests.push({start:i, size});
  const middle = (start + end - size) / 2;
  return requests.sort((a,b) => Math.abs(a.start - middle) - Math.abs(b.start - middle));
}

export function waveKey(tile: WaveTile) {
  return tile.size + "/" + tile.start;
}
