import type { Caption, Word } from "./domain";

export type AlignedWord = Word & { from: number; to: number };

const compact = (text: string) => text.replace(/\s/gu, "");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MAX_WORD_TEXT = 1_000;

/** Source times are absolute. Offsets are UTF-16 positions in the displayed
 * caption, including any differences in whitespace introduced by the ASR. */
export function alignedWords(caption: Caption): AlignedWord[] | null {
  const { text, words, start, end } = caption;
  if (!words?.length || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null;
  // Providers without word alignment can wrap a whole segment in a single record.
  if (words.length === 1 && caption.reasons.includes("timing") && /\S\s+\S/u.test(text)) return null;
  const positions: number[] = [];
  for (let i = 0; i < text.length; i++) if (!/\s/u.test(text[i]!)) positions.push(i);
  const boundaries = graphemes.segment(text);
  const aligned: AlignedWord[] = [];
  let offset = 0;
  let previousEnd = start;
  for (const word of words) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end)
      || word.start < previousEnd || word.end > end || word.start >= word.end) return null;
    const token = compact(word.text);
    if (!token || offset + token.length > positions.length) return null;
    const from = positions[offset]!;
    offset += token.length;
    const to = positions[offset - 1]! + 1;
    const label = text.slice(from, to);
    if (compact(label) !== token || boundaries.containing(from)?.index !== from
      || (to < text.length && boundaries.containing(to)?.index !== to)) return null;
    aligned.push({ ...word, text: label, from, to });
    previousEnd = word.end;
  }
  return offset === positions.length ? aligned : null;
}

/** Store the displayed separators with the following word. This lets the cut
 * exporter reconstruct both spaced and unspaced text after a split or merge. */
export function fitWords(caption: Caption, words: Word[]): Word[] | undefined {
  const aligned = alignedWords({ ...caption, words });
  if (!aligned) return undefined;
  const result: Word[] = [];
  for (const [index, word] of aligned.entries()) {
    const from = index ? aligned[index - 1]!.to : word.from;
    // The portable format limits word.text, including any preceding spaces.
    const text = word.to - from <= MAX_WORD_TEXT ? caption.text.slice(from, word.to)
      : word.text.length < MAX_WORD_TEXT ? " " + word.text : word.text;
    if (text.length > MAX_WORD_TEXT) return undefined;
    // Selections may carry UI offsets or references. Only project fields belong here.
    const { start, end, probability } = word;
    result.push(probability === undefined ? { start, end, text } : { start, end, text, probability });
  }
  return result;
}

/** In the unrestricted textarea, only infer a correction if unchanged tokens
 * anchor exactly one changed slot. An explicit word edit has its own index. */
export function wordsAfterEdit(original: Caption, next: Caption): Word[] | undefined {
  if (!original.words?.length) return undefined;
  if (original.text === next.text) {
    // A shorter cue may clip a recognized word. Never shift its absolute source time.
    return alignedWords(original) && alignedWords({ ...next, words: original.words }) ? original.words : undefined;
  }
  const aligned = alignedWords(original);
  if (!aligned) return undefined;
  if (compact(original.text) === compact(next.text)) return fitWords(next, original.words);
  const previous = original.text.trim().split(/\s+/u);
  if (aligned.length < 2 || previous.length !== aligned.length || aligned.some((word, i) => word.text !== previous[i])) return undefined;
  const tokens = next.text.trim().split(/\s+/u);
  if (tokens.length !== aligned.length) return undefined;
  const changed = aligned.filter((word, i) => tokens[i] !== word.text);
  if (changed.length !== 1) return undefined;
  const index = aligned.indexOf(changed[0]!);
  const words = original.words.slice();
  words[index] = { start: changed[0]!.start, end: changed[0]!.end, text: tokens[index]! };
  return fitWords(next, words);
}

export function wordsAfterSplit(source: Caption, left: Caption, right: Caption): [Word[]?, Word[]?] {
  const aligned = alignedWords(source);
  if (!aligned) return [];
  const offset = compact(left.text).length;
  let length = 0;
  const boundary = aligned.findIndex(word => {
    length += compact(word.text).length;
    return length === offset;
  });
  if (boundary < 0 || boundary === aligned.length - 1) return [];
  return [fitWords(left, source.words!.slice(0, boundary + 1)), fitWords(right, source.words!.slice(boundary + 1))];
}

export function wordsAfterMerge(sources: Caption[], result: Caption): Word[] | undefined {
  if (sources.some(caption => !alignedWords(caption))) return undefined;
  return fitWords(result, sources.flatMap(caption => caption.words!));
}

function selectedWord(caption: Caption, index: number): AlignedWord {
  const word = alignedWords(caption)?.[index];
  if (!word) throw new Error("단어 시간과 자막이 일치하지 않습니다.");
  return word;
}

export function deleteWord(caption: Caption, index: number): Caption {
  const word = selectedWord(caption, index);
  let left = caption.text.slice(0, word.from);
  let right = caption.text.slice(word.to);
  // Consume only a redundant separator, preserving adjacent punctuation and line breaks.
  if (!left.trim()) { left = ""; right = right.trimStart(); }
  else if (!right.trim()) { left = left.trimEnd(); right = ""; }
  else if (/\s$/u.test(left) && /^\s/u.test(right)) {
    if (/^[ \t]*[\r\n]/u.test(right)) left = left.replace(/[ \t]+$/u, "");
    else right = right.replace(/^[ \t]+/u, "");
  } else if (/^[,.!?。！？、]/u.test(right)) left = left.replace(/[ \t]+$/u, "");
  const next = { ...caption, text: left + right };
  const remaining = caption.words!.filter((_, i) => i !== index);
  const words = remaining.length ? fitWords(next, remaining) : undefined;
  if (remaining.length && !words) throw new Error("단어 시간과 자막이 일치하지 않습니다.");
  return { ...next, words, reviewed: false, speakerEvidence: undefined,
    reasons: caption.reasons.includes("edited") ? caption.reasons : [...caption.reasons, "edited"] };
}

export function correctWord(caption: Caption, index: number, text: string): Caption {
  const word = selectedWord(caption, index);
  const label = text.trim();
  if (!label || label.length > MAX_WORD_TEXT || /[\s\u0000-\u001f\u007f]/u.test(label))
    throw new Error("공백 없이 한 단어를 1,000자 이내로 입력하세요.");
  if (label === word.text) return caption;
  const corrected = caption.text.slice(0, word.from) + label + caption.text.slice(word.to);
  if (corrected.length > 10_000) throw new Error("자막 한 개는 10,000자 이하여야 합니다. 나누어서 편집하세요.");
  const words = caption.words!.slice();
  words[index] = { start: word.start, end: word.end, text: label };
  const next = { ...caption, text: corrected };
  const fitted = fitWords(next, words);
  if (!fitted) throw new Error("단어 시간과 자막이 일치하지 않습니다.");
  return { ...next, words: fitted, reviewed: false, speakerEvidence: undefined,
    reasons: caption.reasons.includes("edited") ? caption.reasons : [...caption.reasons, "edited"] };
}

export function retimeWord(caption: Caption, index: number, start: number, end: number): Caption {
  const word = selectedWord(caption, index);
  if (word.start === start && word.end === end) return caption;
  const words = caption.words!.slice();
  words[index] = { start, end, text: words[index]!.text };
  const next: Caption = { ...caption, words, reviewed: false, speakerEvidence: undefined,
    reasons: caption.reasons.includes("timing") ? caption.reasons : [...caption.reasons, "timing"] };
  if (!alignedWords(next)) throw new Error("단어 시간은 자막 안에서 이웃 단어와 겹치지 않아야 합니다.");
  return next;
}
