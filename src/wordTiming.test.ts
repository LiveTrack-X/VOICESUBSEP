import { describe, expect, it } from "vitest";
import { applyCaptionMerge, applyCaptionSplit, planCaptionMerge, planCaptionSplit } from "./captionRestructure";
import { projectForEditedExport } from "./cuts";
import { createProject, parseProject, type Caption, type Word } from "./domain";
import { editCaption, mergeCaptions, splitCaption } from "./editorOperations";
import { createProjectSession, editProjectSession, redoProjectSession, undoProjectSession } from "./projectSession";
import { alignedWords, correctWord, deleteWord, fitWords, retimeWord } from "./wordTiming";

function cue(): Caption {
  return {
    id: "a", start: 1, end: 4, speakerId: "speaker-1", text: "안녕 작은 세상!", reviewed: true, reasons: [],
    words: [
      { start: 1.1, end: 1.5, text: "안녕", probability: .93 },
      { start: 1.6, end: 2.3, text: " 작은", probability: .82 },
      { start: 2.4, end: 3.6, text: " 세상!", probability: .96 },
    ],
    translation: { sourceText: "안녕 작은 세상!", texts: { en: "Hello little world!" } },
    speakerEvidence: { version: 1, method: "activity", reasons: [], activity: [], words: [] },
  };
}

const project = (...captions: Caption[]) => ({ ...createProject(1), duration: 5, captions });

describe("mapping absolute ASR times to the editor", () => {
  it("maps UTF-16 offsets across punctuation, unspaced Korean, emoji and line breaks", () => {
    const source = { ...cue(), text: "  안녕🙂\n  세상!  " };
    source.words![1]!.text = " 🙂";
    const aligned = alignedWords(source)!;
    expect(aligned.map(({ text, from, to }) => [text, from, to])).toEqual([
      ["안녕", 2, 4], ["🙂", 4, 6], ["세상!", 9, 12],
    ]);
    const fitted = fitWords(source, aligned);
    expect(fitted?.map(word => word.text)).toEqual(["안녕", "🙂", "\n  세상!"]);
    expect(parseProject(JSON.stringify(project({ ...source, words: fitted }))).captions[0]!.words).toEqual(fitted);
  });
  it("accepts genuine single words but hides segment placeholders", () => {
    const source = cue();
    const single: Caption = { ...source, text: "안녕", words: source.words!.slice(0, 1), reasons: ["timing"] };
    expect(alignedWords(single)).toHaveLength(1);
    expect(alignedWords({ ...single, text: source.text, words: [{ start: 1, end: 4, text: source.text }] })).toBeNull();
    expect(correctWord(single, 0, "여보세요").words).toEqual([{ start: 1.1, end: 1.5, text: "여보세요" }]);
  });
  it("rejects incomplete, ambiguous or unsafe records and never fabricates missing times", () => {
    const source = cue();
    expect(alignedWords({ ...source, words: undefined })).toBeNull();
    expect(alignedWords({ ...source, words: [] })).toBeNull();
    expect(alignedWords({ ...source, text: source.text + "?" })).toBeNull();
    const [a, b, c] = source.words!;
    for (const bad of [{ start: .9 }, { end: 1.7 }, { start: NaN }, { end: Infinity }, { end: 1.1 }, { text: " " }, { text: "다른" }])
      expect(alignedWords({ ...source, words: [{ ...a!, ...bad }, b!, c!] })).toBeNull();
    expect(alignedWords({ ...source, words: [a!, b!, { ...c!, end: 4.01 }] })).toBeNull();
    expect(alignedWords({ ...source, text: "한", words: [{ ...a!, text: "ᄒ" }, { ...b!, text: "ᅡᆫ" }] })).toBeNull();
    expect(() => correctWord({ ...source, words: undefined }, 0, "하나")).toThrow(/일치/);
  });
});

describe("word editing", () => {
  it("corrects exactly one repeated word without losing spacing or neighboring probabilities", () => {
    const source = { ...cue(), text: "안녕  안녕\n세상!" };
    source.words![1]!.text = " 안녕";
    const original = project(source), before = structuredClone(original);
    const session = editProjectSession(createProjectSession(original), p => ({ ...p, captions: [correctWord(source, 1, " 넓은 ")] }));
    const changed = session.current.captions[0]!;
    expect(changed).toMatchObject({ text: "안녕  넓은\n세상!", reviewed: false, reasons: ["edited"] });
    expect(changed.speakerEvidence).toBeUndefined();
    expect(changed.translation?.sourceText).not.toBe(changed.text);
    expect(changed.words).toEqual([source.words![0], { start: 1.6, end: 2.3, text: "  넓은" }, { ...source.words![2], text: "\n세상!" }]);
    expect(original).toEqual(before);
    expect(undoProjectSession(session).current).toBe(original);
    expect(redoProjectSession(undoProjectSession(session)).current).toEqual(session.current);
    expect(parseProject(JSON.stringify(session.current)).captions).toEqual([changed]);
  });
  it("validates correction constraints and keeps no-op history clean", () => {
    const source = cue();
    expect(correctWord(source, 1, "작은")).toBe(source);
    for (const label of ["", " ", "크고 넓은", "하\u0000나", "가".repeat(1001)]) expect(() => correctWord(source, 1, label)).toThrow();
    expect(() => correctWord(source, -1, "하나")).toThrow();
    expect(() => correctWord({ ...source, text: source.text.padEnd(10000) }, 1, "하나둘")).toThrow(/10,000/);
    const maxWord = correctWord(source, 1, "가".repeat(1000));
    expect(parseProject(JSON.stringify(project(maxWord))).captions).toEqual([maxWord]);
  });
  it("allows touching neighbors and rejects empty, inverted, overlapping and out-of-cue edits", () => {
    const source = cue();
    expect(retimeWord(source, 1, 1.6, 2.3)).toBe(source);
    const changed = retimeWord(source, 1, 1.5, 2.4);
    expect(changed).toMatchObject({ reviewed: false, reasons: ["timing"], translation: source.translation });
    expect(changed.words).toEqual([source.words![0], { start: 1.5, end: 2.4, text: " 작은" }, source.words![2]]);
    expect(changed.speakerEvidence).toBeUndefined();
    expect(retimeWord(changed, 1, 1.6, 2.3).reasons).toEqual(["timing"]);
    for (const [index, start, end] of [[0, .99, 1.5], [1, 1.49, 2], [1, 2, 2.41], [2, 3, 4.01], [1, 2, 2], [1, 2, 1.9], [1, NaN, 2], [1, 2, Infinity]])
      expect(() => retimeWord(source, index, start, end)).toThrow();
  });
  it("retains only clear one-slot corrections and whitespace edits in free text", () => {
    const source = cue();
    const changed = editCaption(source, { text: "안녕 넓은 세상!" });
    expect(changed.words?.[1]).toEqual({ start: 1.6, end: 2.3, text: " 넓은" });
    expect(alignedWords(editCaption(changed, { text: "안녕넓은\n세상!" }))).toHaveLength(3);
    for (const text of ["안녕 세상!", "안녕 새 작은 세상!", "잘 가 세상!", ""]) expect(editCaption(source, { text }).words).toBeUndefined();
    expect(editCaption({ ...source, text: "오래된 문구" }, { text: source.text }).words).toBeUndefined();
    expect(editCaption(changed, { start: 1.2 }).words).toBeUndefined();
  });
});

describe("alignment across structural edits", () => {
  it("round-trips a split at a shared sub-millisecond boundary, merge and cut export", () => {
    const source = cue();
    source.words![0]!.end = source.words![1]!.start = 1.56789;
    const plan = planCaptionSplit(source, { kind: "cursor", offset: 3 });
    expect(plan.time).toBe(1.56789);
    const split = applyCaptionSplit(project(source), plan, "b");
    expect(split.captions.map(c => alignedWords(c)?.length)).toEqual([1, 2]);
    const merged = applyCaptionMerge(split, planCaptionMerge(split, ["a", "b"], source.speakerId));
    expect(merged.captions[0]!.words).toEqual(source.words);
    expect(parseProject(JSON.stringify(merged)).captions).toEqual(merged.captions);
    const exported = projectForEditedExport({ ...merged, schemaVersion: 2, cuts: [{ id: "cut", start: 1.56789, end: 2.3 }] });
    expect(exported.issues).toEqual([]);
    expect(exported.project.captions.map(c => c.text)).toEqual(["안녕", "세상!"]);
  });
  it("drops partial words without inventing timing when the user overrides a boundary", () => {
    const source = cue();
    const splitAt = (offset: number, time: number) => applyCaptionSplit(project(source), planCaptionSplit(source, { kind: "cursor", offset, time }), "b");
    expect(splitAt(1, 1.3).captions.map(c => c.words)).toEqual([undefined, undefined]);
    expect(splitAt(2, 1.3).captions.map(c => alignedWords(c)?.length)).toEqual([undefined, 2]);
    const split = splitCaption(project(source), "a", 1.55, "b");
    expect(split.captions.map(c => alignedWords(c)?.length)).toEqual([1, 2]);
    expect(mergeCaptions(split, "a", "b").captions[0]!.words).toEqual(source.words);
  });
  it("does not join stale, missing or overlapping word times", () => {
    const a = cue();
    const b = (words?: Word[]): Caption => ({ ...cue(), id: "b", start: 3, end: 5, text: "둘", words });
    const merge = (other: Caption) => planCaptionMerge(project(a, other), ["a", "b"], a.speakerId).result;
    expect(merge(b()).words).toBeUndefined();
    expect(merge(b([{ start: 4, end: 5, text: "셋" }])).words).toBeUndefined();
    expect(merge(b([{ start: 3.5, end: 5, text: "둘" }])).words).toBeUndefined();
    expect(merge(b([{ start: 3.6, end: 5, text: "둘" }])).words).toHaveLength(4);
  });
});

describe("delete a word from the caption only", () => {
  it.each([[0, "작은 세상!"], [1, "안녕 세상!"], [2, "안녕 작은"]] as const)("removes token %i and preserves all other timestamps", (index, text) => {
    const original = cue();
    const next = deleteWord(original, index);
    expect(next).toMatchObject({ text, start: 1, end: 4, reviewed: false, reasons: ["edited"] });
    expect(next.speakerEvidence).toBeUndefined();
    expect(alignedWords(next)?.map(w => [w.start, w.end])).toEqual(original.words!.filter((_,i) => i !== index).map(w => [w.start,w.end]));
    expect(original.text).toBe("안녕 작은 세상!");
  });
  it("leaves the last empty row in place and refuses stale indexes", () => {
    const last = deleteWord(deleteWord(cue(), 0), 0);
    expect(deleteWord(last,0)).toMatchObject({ text:"", words:undefined });
    expect(() => deleteWord(last,1)).toThrow();
  });
});