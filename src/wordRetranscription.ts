import type { Caption, Project, Word } from "./domain";
import { normalizeCuts } from "./cuts";
import { editCaption } from "./editorOperations";
import { parseMediaIdentity, sameMediaIdentity } from "./mediaIdentity";
import type { SpeechToolJob, SpeechToolSnapshot } from "./speechTools";
import { alignedWords, fitWords } from "./wordTiming";

const INVALID = "선택 구간의 재전사 결과를 확인할 수 없습니다. 다시 시도하세요.";
const STALE = "검토 중 프로젝트·원본·트랙이 변경되었습니다. 다시 실행하세요.";
export const WORD_RANGE_ERROR = "재전사할 단어를 0.1~30초 범위로 선택하세요.";

export function wordSelection(caption: Caption, first: number, last: number) {
  const words = alignedWords(caption), left = words?.[first], right = words?.[last];
  if (!left || !right || first > last || right.end - left.start < .1 - 1e-9 || right.end - left.start > 30 + 1e-9) return null;
  return { caption, first, last, start: left.start, end: right.end, from: left.from, to: right.to,
    text: caption.text.slice(left.from, right.to) };
}
type Selection = NonNullable<ReturnType<typeof wordSelection>>;

export function parseLocalModels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 8 || new Set(value).size !== value.length ||
    !value.every(model => typeof model === "string" && /^(whisper-(tiny|base|small|medium|large-v3(-turbo)?)|cohere-(nano|full))$/u.test(model)))
    throw new Error(INVALID);
  return value;
}

function parseWord(raw: unknown, range: Selection): Word {
  if (!raw || typeof raw !== "object") throw new Error(INVALID);
  const { text, start, end, probability } = raw as Partial<Word>;
  if (typeof text !== "string" || text.length > 1000 || !text.trim() || /[\u0000-\u001f\u007f]/u.test(text)
    || typeof start !== "number" || typeof end !== "number" || !(start >= range.start && end <= range.end && start < end)
    || probability !== undefined && !(Number.isFinite(probability) && probability >= 0 && probability <= 1)) throw new Error(INVALID);
  return { text, start, end, ...(probability !== undefined ? { probability } : {}) };
}

/** Construct a preview without editing the project. The audio, timing, and text
 * are bound to one job and the exact selected words on the original clock. */
export function wordSuggestion(snapshot: SpeechToolSnapshot, range: Selection, model: string, language: string, job: SpeechToolJob) {
  const result = job.result as Record<string, unknown> | undefined;
  const { caption, first, last, from, to } = range;
  if (!result || job.kind !== "word-retranscribe" || job.status !== "completed" || !/^[a-f0-9]{32}$/u.test(job.id)
    || result.originalUrl !== '/api/speech-tools/jobs/' + job.id + '/audio/original.wav'
    || result.model !== model || result.language !== language || result.start !== range.start || result.end !== range.end
    || result.mediaId !== snapshot.mediaId || result.audioTrack !== snapshot.audioTrack
    || !sameMediaIdentity(parseMediaIdentity(result.sourceIdentity), snapshot.sourceIdentity)
    || !snapshot.project.captions.includes(caption) || range.end > snapshot.project.duration
    || !Array.isArray(result.words) || !result.words.length || result.words.length > 512 || !Array.isArray(result.warnings)
    || result.warnings.length > 100 || !result.warnings.every(w => typeof w === "string" && w.length < 3000)) throw new Error(INVALID);
  const replacement = result.words.map(raw => parseWord(raw, range));
  if (snapshot.project.cuts?.length) {
    const cuts = normalizeCuts(snapshot.project.cuts, snapshot.project.duration);
    // A new word straddling a cut would invalidate edited subtitle export.
    for (const word of replacement) {
      const start = Math.round(word.start * 1e6) / 1e6, end = Math.round(word.end * 1e6) / 1e6;
      if (cuts.some(cut => (start < cut.start && cut.start < end) || (start < cut.end && cut.end < end)))
        throw new Error("후보 단어가 제외 구간 경계에 걸립니다. 경계 안쪽의 단어만 선택하세요.");
    }
  }
  const text = replacement.map(word => word.text).join("").trim();
  if (!/[\p{L}\p{N}]/u.test(text)) throw new Error(INVALID);
  const edited = editCaption(caption, { text: caption.text.slice(0, from) + text + caption.text.slice(to) });
  const words = fitWords(edited, [...caption.words!.slice(0, first), ...replacement, ...caption.words!.slice(last + 1)]);
  if (!words || words.length > 10_000) throw new Error(INVALID);
  const reasons = new Set(edited.reasons);
  reasons.add("edited");
  if (result.warnings.length) reasons.add("speech_uncertain");
  const next: Caption = { ...edited, words, reviewed: false, speakerEvidence: undefined, reasons: [...reasons] };
  return { snapshot, caption, next, text, replacement, originalUrl: result.originalUrl, warnings: result.warnings as string[] };
}

export type WordSuggestion = ReturnType<typeof wordSuggestion>;

export function applyWordSuggestion(project: Project, { snapshot, caption, next }: WordSuggestion): Project {
  if (project !== snapshot.project || !project.captions.includes(caption) ||
    !sameMediaIdentity(project.mediaIdentity, snapshot.sourceIdentity)) throw new Error(STALE);
  return { ...project, captions: project.captions.map(current => current === caption ? next : current) };
}
