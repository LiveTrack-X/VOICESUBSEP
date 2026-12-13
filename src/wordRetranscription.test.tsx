import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WordRetranscribeDialog } from "./components/WordRetranscribeDialog";
import { createProject, parseProject, serializeProject, type Caption } from "./domain";
import { I18nProvider } from "./i18n";
import { createProjectSession, editProjectSession, undoProjectSession } from "./projectSession";
import { makeSpeechToolSnapshot, parseSpeechToolJob } from "./speechTools";
import { applyWordSuggestion, parseLocalModels, wordSelection, wordSuggestion } from "./wordRetranscription";

function fixture() {
  const identity = { sha256: "a".repeat(64), bytes: 2048 };
  const caption: Caption = {
    id: "c", start: 5, end: 7, speakerId: "speaker-1", text: "첫  오타\n끝!", reviewed: true, reasons: [],
    words: [{ start: 5.05, end: 5.5, text: "첫", probability: .75 }, { start: 5.5, end: 6.4, text: " 오타" },
      { start: 6.5, end: 7, text: "\n끝!", probability: .95 }],
    style: { bold: true },
  };
  const media = { id: "b".repeat(32), name: "test.wav", duration: 10, url: "/api/media/test/file",
    audioTracks: [{ index: 2, label: "Original", channels: 1 }], ...identity };
  const project = { ...createProject(1), mediaName: media.name, duration: media.duration, mediaIdentity: identity, captions: [caption] };
  const snapshot = makeSpeechToolSnapshot(project, 0, media, 2);
  const range = wordSelection(caption, 1, 1)!;
  const id = "d".repeat(32);
  const result = { model: "cohere-nano", language: "ko", start: range.start, end: range.end, audioTrack: 2,
    sourceIdentity: identity, mediaId: media.id, originalUrl: "/api/speech-tools/jobs/" + id + "/audio/original.wav", warnings: [],
    words: [{ start: 5.6, end: 5.9, text: " 바른", probability: .8 }, { start: 6, end: 6.4, text: " 단어." }] };
  const job = parseSpeechToolJob({ id, kind: "word-retranscribe", status: "completed", stage: "completed", progress: 1, result });
  return { project, caption, snapshot, media, range, result, job };
}

describe("selected-word retranscription", () => {
  it("opens with the exact original phrase and waits for a user request", () => {
    const { project, caption, media } = fixture();
    const update = vi.fn();
    const html = renderToStaticMarkup(<I18nProvider><WordRetranscribeDialog project={project} caption={caption}
      first={1} last={1} file={{ kind: "desktop-media", media, size: media.bytes, name: media.name }}
      update={update} onClose={vi.fn()} /></I18nProvider>);
    expect(html).toContain("첫  <mark>오타</mark>");
    expect(html).toContain("재전사 시작");
    expect(html).not.toContain("선택 문구 교체");
    expect(update).not.toHaveBeenCalled();
  });

  it("previews a replacement and commits exactly once with the original separators, speaker and outside times", () => {
    const { project, caption, snapshot, range, job } = fixture();
    const candidate = wordSuggestion(snapshot, range, "cohere-nano", "ko", job);
    expect(candidate.text).toBe("바른 단어.");
    expect(project.captions[0]?.text).toBe("첫  오타\n끝!");
    const session = editProjectSession(createProjectSession(project), p => applyWordSuggestion(p, candidate));
    const accepted = parseProject(serializeProject(session.current)).captions[0]!;
    expect(accepted).toMatchObject({ text: "첫  바른 단어.\n끝!", id: caption.id, start: 5, end: 7, speakerId: caption.speakerId,
      reviewed: false, style: caption.style, reasons: ["edited"] });
    expect(accepted.words).toEqual([caption.words![0], { text: "  바른", start: 5.6, end: 5.9, probability: .8 },
      { text: " 단어.", start: 6, end: 6.4 }, caption.words![2]]);
    expect(undoProjectSession(session).current).toBe(project);
    expect(() => applyWordSuggestion({ ...project }, candidate)).toThrow();
  });

  it("keeps unspaced writing intact and supports multiple selected words", () => {
    const { caption, snapshot, result, job } = fixture();
    caption.text = "첫오타끝!";
    const range = wordSelection(caption, 0, 1)!;
    const candidate = wordSuggestion(snapshot, range, "cohere-nano", "ko", {
      ...job, result: { ...result, start: range.start, words: [{ start: 5.1, end: 6, text: " 正文" }] },
    });
    expect(candidate.next.text).toBe("正文끝!");
    expect(candidate.next.words?.map(word => word.text)).toEqual(["正文", "끝!"]);
  });

  it("preserves review warnings and blocks words that would straddle an existing cut", () => {
    const { snapshot, range, job, result } = fixture();
    const candidate = wordSuggestion(snapshot, range, "cohere-nano", "ko", { ...job, result: { ...result, warnings: ["uncertain"] } });
    expect(candidate.next.reasons).toContain("speech_uncertain");
    const cut = { id: "cut-1", start: 5.75, end: 6.4 };
    const withCut = { ...snapshot, project: { ...snapshot.project, cuts: [cut] } };
    expect(() => wordSuggestion(withCut, range, "cohere-nano", "ko", job)).toThrow(/경계/);
    cut.start = 5.9;
    expect(wordSuggestion(withCut, range, "cohere-nano", "ko", job).replacement).toEqual(result.words);
  });

  it("refuses unrelated media, tracks, jobs, languages, invalid times, and missing speech", () => {
    const { snapshot, range, job, result } = fixture();
    for (const change of [
      { sourceIdentity: { ...result.sourceIdentity, bytes: 1 } }, { audioTrack: 1 }, { mediaId: "0".repeat(32) },
      { originalUrl: "/api/speech-tools/jobs/" + "f".repeat(32) + "/audio/original.wav" }, { start: 5 }, { end: 7 },
      { model: "whisper-tiny" }, { language: "auto" }, { words: [] }, { words: [...result.words].reverse() },
      ...[{ start: 5.49 }, { end: 6.41 }, { start: 5.9 }, { end: NaN }, { probability: -1 }, { text: ",,," }].map(change =>
        ({ words: [{ ...result.words[0], ...change }] })),
    ]) expect(() => wordSuggestion(snapshot, range, "cohere-nano", "ko", { ...job, result: { ...result, ...change } })).toThrow();
    expect(() => wordSuggestion(snapshot, range, "cohere-nano", "ko", { ...job, status: "cancelled" })).toThrow();
  });

  it("selects only aligned ranges between 0.1 and 30 seconds and accepts known local models", () => {
    const { caption } = fixture();
    expect(wordSelection(caption, 2, 0)).toBeNull();
    expect(wordSelection({ ...caption, text: "changed" }, 1, 1)).toBeNull();
    for (const duration of [0.09, .1, 30, 30.001]) {
      const range = wordSelection({ ...caption, start: 5, end: 40, text: "한", words: [{ text: "한", start: 5, end: 5 + duration }] }, 0, 0);
      expect(!!range).toBe(duration >= .1 && duration <= 30);
    }
    expect(parseLocalModels(["whisper-large-v3-turbo", "cohere-full"])).toHaveLength(2);
    for (const value of [["cloud"], ["whisper-small", "whisper-small"], ["whisper-../file"]]) expect(() => parseLocalModels(value)).toThrow();
  });
});
