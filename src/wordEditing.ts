import type { Caption, CutRange, Project } from "./domain";
import { orderedCaptions } from "./captionRestructure";
import { addCut, projectForEditedExport } from "./cuts";
import { displayWords } from "./captionPlayback";
import type { AlignedWord } from "./wordTiming";

export type Token = AlignedWord & {
  caption: Caption;
  row: number;
  index: number;
  rank: number;
  suggestion: "filler" | "repeat" | null;
};
export type Transcript = { rows: { caption: Caption; words: Token[] }[]; tokens: Token[] };
export type Phrase = { first: Token; last: Token; text: string; start: number; end: number };

export function wordAccent(base: string) {
  return parseInt(base.slice(1, 3), 16) > 200 && parseInt(base.slice(3, 5), 16) > 160
    && parseInt(base.slice(5, 7), 16) < 130 ? "#5eead4" : "#ffd54a";
}

const fillers = new Set(["어", "어어", "음", "으음", "아", "그", "저기", "뭐랄까", "uh", "um", "erm", "えー", "あの", "えっと", "嗯", "呃", "eh", "em"]);
const normalized = (word: string) => word.toLowerCase().replace(/^\p{P}+|\p{P}+$/gu, "");

// A neighboring edit can change the first word's repeat status, or move this
// row's global ranks. Cache only when all of those inputs still agree.
type CachedRow = {
  value: Transcript["rows"][number];
  row: number;
  rank: number;
  previousText?: string;
  previousSpeaker?: string | null;
  previousEnd?: number;
};
const rowsByCaption = new WeakMap<Caption, CachedRow>();
function rowAt(caption: Caption, row: number, rank: number, previous?: Token) {
  const cached = rowsByCaption.get(caption);
  if (cached?.row === row && cached.rank === rank && cached.previousText === previous?.text
    && cached.previousSpeaker === previous?.caption.speakerId && cached.previousEnd === previous?.end)
    return cached.value;
  const aligned = displayWords(caption);
  const first = aligned[0];
  let priorKey = first && previous && caption.speakerId !== null && previous.caption.speakerId === caption.speakerId
    && first.start >= previous.end && first.start - previous.end < .8 ? normalized(previous.text) : "";
  const words = aligned.map((word, index): Token => {
    const key = normalized(word.text);
    const repeat = key && key === priorKey && (!index || word.start - aligned[index - 1]!.end < .8);
    priorKey = key;
    return { ...word, row, caption, index, rank: rank + index,
      suggestion: repeat ? "repeat" : fillers.has(key) ? "filler" : null };
  });
  const value = { caption, words };
  rowsByCaption.set(caption, { value, row, rank, previousText: previous?.text,
    previousSpeaker: previous?.caption.speakerId, previousEnd: previous?.end });
  return value;
}

/** Keep document order separate from source time. Two people may speak at once. */
export function buildTranscript(captions: Caption[]): Transcript {
  const tokens: Token[] = [];
  let previous: Token | undefined;
  const rows = orderedCaptions(captions).map((caption, row) => {
    const current = rowAt(caption, row, tokens.length, previous);
    for (const word of current.words) tokens.push(word);
    previous = current.words.at(-1);
    return current;
  });
  return { tokens, rows };
}

/** Normalized cuts are sorted, but adjacent tokens can belong to overlapping
 * speakers. Find each token's candidate interval without assuming time order. */
export function excludedRanks(tokens: Token[], cuts: readonly CutRange[]) {
  const ranks = new Set<number>();
  if (!cuts.length) return ranks;
  for (const word of tokens) {
    let lo = 0, hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cuts[mid]!.end < word.end) lo = mid + 1;
      else hi = mid;
    }
    if (lo < cuts.length && cuts[lo]!.start <= word.start) ranks.add(word.rank);
  }
  return ranks;
}

export function selectedPhrase(doc: Transcript, anchor: Token, focus: Token): Phrase | null {
  const [first, last] = anchor.rank <= focus.rank ? [anchor, focus] : [focus, anchor];
  const parts: string[] = [];
  let start = first.start, end = last.end;
  for (let i = first.row; i <= last.row; i++) {
    const { caption, words } = doc.rows[i]!;
    if (!words.length) return null;
    const a = i === first.row ? first : words[0]!;
    const b = i === last.row ? last : words.at(-1)!;
    start = Math.min(start, a.start);
    end = Math.max(end, b.end);
    parts.push(caption.text.slice(a.from, b.to));
  }
  return { first, last, start, end, text: parts.join("\n") };
}

/** Reject partial words, surface additional voices in the same media interval. */
export function planPhraseCut(project: Project, doc: Transcript, phrase: Phrase) {
  const { first, last, start, end } = phrase;
  const next = addCut(project, start, end);
  const affected = doc.rows.filter(({ caption }) => caption.end > start && caption.start < end);
  const extra = affected.filter(({ words }) => !words.length || words.some(w =>
    (w.rank < first.rank || w.rank > last.rank) && w.end > start && w.start < end));
  const ids = new Set(affected.map(row => row.caption.id));
  if (projectForEditedExport(next).issues.some(issue => ids.has(issue.captionId)))
    throw new Error("다른 단어나 시간 정보가 없는 자막이 잘립니다. 범위를 조정하세요.");
  return { next, extra: extra.map(row => row.caption) };
}
