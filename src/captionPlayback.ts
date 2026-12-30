import type { Caption } from "./domain";
import { alignedWords, type AlignedWord } from "./wordTiming";

/** Project edits replace caption objects. Keep the UI's expensive UTF-16
 * alignment attached to that immutable snapshot, never to a reusable ID. */
const alignments = new WeakMap<Caption, AlignedWord[]>();
export function displayWords(caption: Caption) {
  let words = alignments.get(caption);
  if (!words) {
    words = alignedWords(caption) ?? [];
    alignments.set(caption, words);
  }
  return words;
}

/** Aligned words cannot overlap. A silence between two words has no highlight. */
export function activeWord<T extends AlignedWord>(words: readonly T[], time: number): T | undefined {
  let low = 0, high = words.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (words[middle]!.end <= time) low = middle + 1;
    else high = middle;
  }
  const word = words[low];
  return word && word.start <= time ? word : undefined;
}

/** Median-split interval index. Pruning by subtree end preserves simultaneous
 * speakers, even if one long caption surrounds many much shorter captions. */
export function createPlaybackIndex<T extends Pick<Caption, "id" | "start" | "end">>(captions: readonly T[]) {
  const entries = captions.map((caption, order) => ({ caption, order, end: caption.end }))
    .sort((a, b) => a.caption.start - b.caption.start);
  function build(lo: number, hi: number): number {
    if (lo >= hi) return -Infinity;
    const mid = (lo + hi) >>> 1;
    const item = entries[mid]!;
    item.end = Math.max(item.end, build(lo, mid), build(mid + 1, hi));
    return item.end;
  }
  build(0, entries.length);
  return (time: number | null, selectedId?: string): T[] => {
    if (time === null || !Number.isFinite(time)) return [];
    const matches: typeof entries = [];
    function visit(lo: number, hi: number, at: number) {
      if (lo >= hi || entries[lo]!.caption.start > at) return;
      const mid = (lo + hi) >>> 1;
      const item = entries[mid]!;
      if (item.end <= at) return;
      visit(lo, mid, at);
      if (item.caption.start > at) return;
      if (at < item.caption.end) matches.push(item);
      visit(mid + 1, hi, at);
    }
    visit(0, entries.length, time);
    // Preserve the original overlay order, including priority for the selection.
    return matches.sort((a, b) =>
      Number(b.caption.id === selectedId) - Number(a.caption.id === selectedId) || a.order - b.order)
      .slice(0, 4).map(item => item.caption);
  };
}

/** Check the actual active objects so gaps, overlapping captions and seeks
 * work without polling React 30 times/second for an unchanged highlight. */
export function samePlaybackFrame(at:ReturnType<typeof createPlaybackIndex<Caption>>, from:number|null, to:number|null, selectedId?:string) {
  if (from === to) return true;
  const a = at(from,selectedId), b = at(to,selectedId);
  return a.length === b.length && a.every((caption,i) => {
    if (caption !== b[i] || from === null || to === null) return false;
    const words = displayWords(caption);
    return activeWord(words,from) === activeWord(words,to);
  });
}
