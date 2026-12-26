import type { Caption, Project } from "./domain";
import { alignedWords } from "./wordTiming";
import { editCaption } from "./editorOperations";
import { orderedCaptions } from "./captionRestructure";

type Span = { start: number; end: number };
const ms = (s: number) => Math.round(s * 1000);
const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

// Segment input uses source milliseconds. Never attach a container hash as
// source_sha256, which describes the exact external mono WAV in this format.
export function segmentationCues(project: Project, speaker: string | null) {
  const captions = orderedCaptions(project.captions);
  const selected = captions.map(c => speaker === null || c.speakerId === speaker);
  const cuts = project.cuts ?? [];
  const blocked = [...cuts, ...captions.filter((_, i) => !selected[i])]
    .sort((a, b) => a.start - b.start);
  let cursor = 0, priorEnd = 0;
  let candidates = 0, held = 0;
  function interval(s: Span) {
    const start_ms = ms(s.start), end_ms = ms(s.end);
    if (start_ms < 0 || end_ms <= start_ms || (project.duration > 0 && end_ms > ms(project.duration)))
      throw new Error("자막과 컷 시간을 확인하세요.");
    return { start_ms, end_ms };
  }
  function protectedRow(s: Span, cue: number) {
    return { cue, ...interval(s), text: "", role: "protected" };
  }
  const rows = captions.map((c, i) => {
    while (cursor < blocked.length && blocked[cursor].end <= c.start) cursor++;
    const conflict = priorEnd > c.start || (i + 1 < captions.length && captions[i + 1].start < c.end);
    priorEnd = Math.max(priorEnd, c.end);
    // A protected caption can cover further cues. Only hide intersecting
    // material, never pass its transcript or a word fragment to the tool.
    if (!selected[i] || (blocked[cursor] && blocked[cursor].start < c.end)) return protectedRow(c, i + 1);
    const aligned = alignedWords(c);
    const words = aligned?.every(w => ms(w.end) > ms(w.start))
      ? aligned.map(w => ({ word: w.text.trim(), ...interval(w) })) : undefined;
    const hold = !!c.deferred || conflict || !c.text.trim() || (!c.reviewed && (c.reasons.length > 0 || !c.speakerId));
    if (hold) held++; else candidates++;
    return { cue: i + 1, ...interval(c), text: c.text, words, manual: c.reviewed || c.reasons.includes("timing"), hold };
  });
  cuts.forEach((cut, i) => rows.push(protectedRow(cut, captions.length + i + 1)));
  return { rows, candidates, held, protectedCount: captions.length - candidates - held };
}

export const RATE = 16000;
export function reviewWindow(project: Project, c: Caption) {
  let start = Math.max(0, c.start - 5), end = Math.min(project.duration, c.end + 5);
  for (const cut of project.cuts ?? []) {
    if (overlap(cut, c)) return null;
    if (cut.end <= c.start) start = Math.max(start, cut.end);
    if (cut.start >= c.end) end = Math.min(end, cut.start);
  }
  const margin = (30 - (c.end - c.start)) / 2;
  if (margin < 0 || end < c.end || start > c.start) return null;
  start = Math.max(start, c.start - margin);
  end = Math.min(end, c.end + margin);
  return { start, end };
}

export function decodeWindow(data: { mediaId: string; audioTrack: number; start: number; duration: number;
  sampleRate: number; pcm16le: string }, id: string, track: number, range: Span) {
  if (data.mediaId !== id || data.audioTrack !== track || data.sampleRate !== RATE ||
      data.start !== range.start || data.duration !== range.end - range.start ||
      typeof data.pcm16le !== "string" || data.pcm16le.length > 1280000) throw new Error();
  const bytes = atob(data.pcm16le);
  if (bytes.length !== Math.round(RATE * data.duration) * 2) throw new Error();
  const pcm = new Float32Array(bytes.length / 2);
  for (let i = 0; i < pcm.length; i++) {
    const sample = bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8);
    pcm[i] = (sample << 16 >> 16) / 32768;
  }
  return pcm;
}

// Measure the same samples heard in the dialog. A level crossing is not proof
// of speech. No shortening, no inference across another cue, no silent edits.
export function reviewEdges(project: Project, c: Caption, range: Span, pcm: Float32Array) {
  const levels: number[] = [], spans: Span[] = [];
  const step = RATE / 200;
  const bin = pcm.length > 4000 * step ? step * 2 : step;
  for (let i = 0; i < pcm.length; i += step) {
    const end = Math.min(pcm.length, i + step);
    let sum = 0;
    for (let j = i; j < end; j++) sum += pcm[j] ** 2;
    const level = Math.sqrt(sum / (end - i));
    // Downsample only the drawing. Keep all 5 ms measurements for detection.
    const column = Math.floor(i / bin);
    levels[column] = Math.max(levels[column] ?? 0, Math.sqrt(level));
    if (level <= 10 ** (-47 / 20)) continue;
    const previous = spans.at(-1);
    if (previous && i - previous.end < 4 * step) previous.end = end;
    else spans.push({ start: i, end });
  }
  const runs = spans.filter(s => s.end - s.start >= 2 * step)
    .map(s => ({ start: range.start + s.start / RATE, end: range.start + s.end / RATE }));
  const words = alignedWords(c);
  const anchor = words ? { start: words[0].start, end: words.at(-1)!.end } : c;
  const sounds = runs.filter(s => overlap(s, anchor));
  const first = sounds[0], last = sounds.at(-1);
  const wave = { levels, secondsPerPoint: bin / RATE };
  const hold = (reason: string) => ({ ...wave, reason, candidate: null });
  if (!first || !last) return hold("소리가 약해 경계를 찾지 못했습니다.");
  if (c.words?.length && !words) return hold("단어 시각을 먼저 확인하세요.");
  const safe = reviewWindow(project, c);
  if (!safe) return hold("30초 이내이며 제외 구간과 겹치지 않는 자막을 선택하세요.");
  let lo = Math.max(range.start, safe.start), hi = Math.min(range.end, safe.end);
  for (const other of project.captions) {
    if (other.id === c.id) continue;
    if (overlap(other, c)) return hold("다른 자막과 겹쳐 제안을 보류했습니다.");
    if (other.end <= c.start) lo = Math.max(lo, other.end);
    if (other.start >= c.end) hi = Math.min(hi, other.start);
  }
  if (first.start < lo || last.end > hi || first.start < anchor.start - .5 || last.end > anchor.end + .5 ||
      first.start <= range.start + .001 || last.end >= range.end - .001)
    return hold("소리가 이어집니다. 앞뒤를 직접 확인하세요.");
  const before = runs[runs.indexOf(first) - 1], after = runs[runs.indexOf(last) + 1];
  if (before) lo = Math.max(lo, (before.end + first.start) / 2);
  if (after) hi = Math.min(hi, (last.end + after.start) / 2);
  const start = Math.min(c.start, Math.ceil(Math.max(lo, first.start - .085) * 1000 - 1e-7) / 1000);
  const end = Math.max(c.end, Math.floor(Math.min(hi, last.end + .175) * 1000 + 1e-7) / 1000);
  if (start === c.start && end === c.end) return hold("현재 경계를 유지합니다.");
  if (words && !editCaption(c, { start, end }).words) return hold("단어 시각을 먼저 확인하세요.");
  return { ...wave, reason: "", candidate: { start, end } };
}

export function applyEdges(project: Project, snapshot: Project, caption: Caption, span: Span) {
  if (project !== snapshot || !project.captions.includes(caption) ||
    !(0 <= span.start && span.start <= caption.start && span.end >= caption.end && span.end <= project.duration) ||
    project.captions.some(c => c !== caption && overlap(c, span)) || project.cuts?.some(cut => overlap(cut, span)))
    throw new Error("자막이 변경되었습니다. 편집 창을 다시 열어주세요.");
  const updated = editCaption(caption, { start: span.start, end: span.end });
  if (caption.words?.length && !updated.words) throw new Error("단어 시각을 먼저 확인하세요.");
  return { ...project, captions: project.captions.map(c => c === caption ? updated : c) };
}
