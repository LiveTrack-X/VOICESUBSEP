import type { Caption, Project } from "./domain";
import { addCut, cutIssues, normalizeCuts } from "./cuts";
import { resizeCaption } from "./timelineEditing";
import { alignedWords } from "./wordTiming";

type Interval = { start: number; end: number; text: string };
type TimelineWord = Interval & { captionId: string; index: number; latestEnd: number };
export type WordTrack = { words: TimelineWord[]; boundaries: number[] };

/** Per speaker, indexed once for both viewport queries and edge drags. */
export function timelineWords(captions: Caption[]): WordTrack {
  const words: TimelineWord[] = [], boundaries: number[] = [];
  for (const caption of captions) {
    alignedWords(caption)?.forEach(({ start, end, text }, index) => {
      words.push({ start, end, text, captionId: caption.id, index, latestEnd: end });
      boundaries.push(start, end);
    });
  }
  words.sort((a, b) => a.start - b.start || a.end - b.end);
  // Captions can overlap even within the same speaker's track.
  for (let i = 1; i < words.length; i++) words[i].latestEnd = Math.max(words[i - 1].latestEnd, words[i].end);
  return { words, boundaries: boundaries.sort((a, b) => a - b) };
}

function firstMatch<T>(values: readonly T[], matches: (value: T) => boolean) {
  let low = 0, high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (matches(values[mid])) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function visibleTimelineWords({ words }: WordTrack, start: number, end: number) {
  const first = firstMatch(words, w => w.latestEnd > start);
  const last = firstMatch(words, w => w.start >= end);
  return words.slice(first, last).filter(w => w.end > start);
}

export function dragCaptionEdge(caption: Caption, edge: "start" | "end", position: number,
                                mediaDuration: number, secondsPerPixel: number, snap?: WordTrack) {
  if (!snap?.boundaries.length) return resizeCaption(caption, edge, position, mediaDuration);
  const { boundaries } = snap;
  const i = firstMatch(boundaries, value => value >= position);
  const before = boundaries[i - 1] ?? -Infinity, after = boundaries[i] ?? Infinity;
  const target = position - before <= after - position ? before : after;
  const snapped = Math.abs(target - position) <= Math.min(.15, 8 * secondsPerPixel);
  const value = snapped ? target : Math.round(position * 100) / 100;
  // Keep the recognized words inside the caption in snap mode. Do not round
  // a true boundary onto the wrong side of a word at sub-centisecond precision.
  const own = alignedWords(caption);
  const safe = !own ? value : edge === "start"
    ? Math.min(value, own[0].start) : Math.max(value, own[own.length - 1].end);
  return resizeCaption(caption, edge, safe, mediaDuration, true);
}

export type SpeechGap = { start: number; end: number; before: string; after: string };

/** This is timing evidence only. Unknown captions block their entire interval.
 * Require aligned words on both sides, including when several voices overlap. */
export function speechGaps(project: Project, minimum: number, padding: number): SpeechGap[] {
  if (!(project.duration > 0 && minimum > 0 && padding >= 0)) return [];
  const activity: Interval[] = [];
  for (const caption of project.captions) {
    const words = alignedWords(caption);
    if (words) for (const word of words) activity.push(word);
    else activity.push({ start: caption.start, end: caption.end, text: "" });
  }
  activity.sort((a, b) => a.start - b.start || b.end - a.end);
  const cuts = normalizeCuts(project.cuts ?? [], project.duration);
  const gaps: SpeechGap[] = [];
  let previous: Interval | undefined;
  let cut = 0;
  for (const next of activity) {
    if (previous?.text && next.text && next.start <= project.duration && next.start - previous.end >= minimum - 1e-9) {
      const start = Math.ceil((previous.end + padding) * 1000 - 1e-6) / 1000;
      const end = Math.floor((next.start - padding) * 1000 + 1e-6) / 1000;
      while (cuts[cut]?.end <= start) cut++;
      if (end > start && (!cuts[cut] || cuts[cut].start >= end))
        gaps.push({ start, end, before: previous.text, after: next.text });
    }
    if (!previous || next.end > previous.end) previous = next;
  }
  return gaps;
}

/** Build the complete change before committing anything to the undo history. */
export function applySpeechGaps(project: Project, source: Project, gaps: SpeechGap[], selected: ReadonlySet<number>): Project {
  if (project !== source) throw new Error("검토 중 프로젝트가 변경되었습니다. 다시 확인한 뒤 후보를 선택하세요.");
  let next = project;
  for (const index of selected) {
    const gap = gaps[index];
    if (!gap) throw new Error("검토 중 프로젝트가 변경되었습니다. 다시 확인한 뒤 후보를 선택하세요.");
    next = addCut(next, gap.start, gap.end);
  }
  if (next !== project) {
    const existing = new Set(cutIssues(project.captions, project.cuts ?? [], project.duration).map(issue => issue.captionId));
    if (cutIssues(next.captions, next.cuts ?? [], next.duration).some(issue => !existing.has(issue.captionId)))
      throw new Error("다른 단어나 시간 정보가 없는 자막이 잘립니다. 범위를 조정하세요.");
  }
  return next;
}
