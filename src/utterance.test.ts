import { describe, expect, it } from "vitest";
import { createProject, exportSrt, parseProject, type Caption, type Project } from "./domain";
import { applyEdges, decodeWindow, RATE, reviewEdges, reviewWindow, segmentationCues } from "./utterance";
import { createProjectSession, editProjectSession, undoProjectSession } from "./projectSession";

const cue: Caption = { id: "a", text: "잠깐 기다려", start: 1, end: 2, reasons: [], speakerId: "speaker-1",
  reviewed: true, words: [{ start: 1, end: 1.4, text: "잠깐" }, { start: 1.5, end: 2, text: " 기다려" }] };
const other: Caption = { ...cue, id: "b", text: "다른 사람", start: 3, end: 4, words: undefined, speakerId: "speaker-2" };
const p: Project = { ...createProject(2), duration: 6, captions: [other, cue] };
function signal(start: number, end: number) {
  return new Float32Array(6 * RATE).fill(.15, Math.round(start * RATE), Math.round(end * RATE));
}
const check = (pcm: Float32Array, project = p, current = cue) =>
  reviewEdges(project, current, { start: 0, end: 6 }, pcm).candidate;

describe("source-clock boundary comparison", () => {
  it("preserves the original until applying one change and round trips words and undo", () => {
    const srt = exportSrt(p);
    const candidate = check(signal(.94, 2.08))!;
    expect(candidate).toEqual({ start: .855, end: 2.255 });
    expect(exportSrt(p)).toBe(srt);
    const session = editProjectSession(createProjectSession(p), q => applyEdges(q, p, cue, candidate));
    expect(session.current.captions[0]).toBe(other);
    expect(parseProject(JSON.stringify(session.current)).captions[1]).toMatchObject({
      ...candidate, words: cue.words, reviewed: false, reasons: ["timing"] });
    expect(exportSrt(undoProjectSession(session).current)).toBe(srt);
    expect(() => applyEdges({ ...p }, p, cue, candidate)).toThrow();
  });
  it("supports SRT and ignores a one-frame click, silence, continuous background and overlap", () => {
    const srt = { ...cue, words: undefined };
    expect(check(signal(.95, 2.05), p, srt)).toEqual({ start: .865, end: 2.225 });
    for (const samples of [signal(0, 0), signal(1.1, 1.105), signal(.1, 5), signal(0, 6)]) expect(check(samples)).toBeNull();
    expect(check(signal(1, 2), { ...p, captions: [cue, { ...other, start: 1.7 }] })).toBeNull();
  });
  it("respects cuts, neighbouring captions and nearby uncaptioned sound", () => {
    const project = { ...p, cuts: [{ id: "x", start: 0, end: .98 }], captions: [cue, { ...other, start: 2.05 }] };
    expect(reviewWindow(project, cue)).toEqual({ start: .98, end: 6 });
    expect(reviewWindow(project, { ...cue, start: .95 })).toBeNull();
    expect(check(signal(1, 2), project)).toEqual({ start: .98, end: 2.05 });
    expect(check(signal(1, 2).fill(.2, 2.1 * RATE, 3 * RATE))?.end).toBe(2.05);
    expect(() => applyEdges(project, project, cue, { start: .95, end: 2 })).toThrow();
    expect(() => applyEdges(project, project, cue, { start: 1, end: 2.1 })).toThrow();
    expect(reviewWindow({ ...p, duration: 200 }, { ...cue, end: 40 })).toBeNull();
  });
  it("rejects mismatched tracks, ranges and old or truncated responses", () => {
    const data = { sampleRate: RATE, mediaId: "a", start: 0, duration: .005, audioTrack: 3, pcm16le: btoa("\0".repeat(160)) };
    const read = (change: Partial<typeof data>) => decodeWindow({ ...data, ...change }, "a", 3, { start: 0, end: .005 });
    expect(read({})).toHaveLength(80);
    for (const v of [{ audioTrack: 0 }, { start: 1 }, { duration: .002 }, { pcm16le: "" }, { mediaId: "b" }])
      expect(() => read(v)).toThrow();
  });
  it("plots the end of a 30 second selection without reducing detection precision", () => {
    const pcm = new Float32Array(RATE * 30).fill(.1, 29 * RATE);
    const review = reviewEdges({ ...p, duration: 30 }, cue, { start: 0, end: 30 }, pcm);
    expect(review.levels).toHaveLength(3000);
    expect(review.secondsPerPoint).toBe(.01);
    expect(review.levels.at(-1)).toBeGreaterThan(0);
  });
});

describe("TTS segment interchange", () => {
  it("holds deferred dialogue even without an automatic review reason",()=>{
    const result=segmentationCues({...p,captions:[{...cue,reviewed:false,deferred:true,reasons:[]}]},null);
    expect(result).toMatchObject({held:1,candidates:0});
  });
  it("orders cues, preserves manual times, omits non-target speech, and reserves cuts", () => {
    const result = segmentationCues({ ...p, cuts: [{ id: "x", start: 5, end: 6 }] }, "speaker-1");
    expect(result.rows).toEqual([
      { cue: 1, start_ms: 1000, end_ms: 2000, text: cue.text, manual: true, hold: false,
        words: [{ word: "잠깐", start_ms: 1000, end_ms: 1400 }, { word: "기다려", start_ms: 1500, end_ms: 2000 }] },
      { cue: 2, start_ms: 3000, end_ms: 4000, role: "protected", text: "" },
      { cue: 3, start_ms: 5000, end_ms: 6000, role: "protected", text: "" },
    ]);
    expect(result.candidates).toBe(1);
  });
  it("does not leak partial dialogue, change reviewed status or emit zero-length words", () => {
    const project = { ...p, cuts: [{ id: "x", start: 1.5, end: 2.4 }] };
    expect(JSON.stringify(segmentationCues(project, null))).not.toContain("잠깐");
    expect(segmentationCues({ ...p, captions: [cue, { ...other, start: 1.99 }] }, "speaker-1").protectedCount).toBe(2);
    const uncertain: Caption = { ...cue, reviewed: false, reasons: ["timing"],
      words: [{ start: 1, end: 1.0001, text: "잠깐" }, cue.words![1]] };
    const result = segmentationCues({ ...p, captions: [uncertain] }, null);
    expect(result.held).toBe(1);
    expect(result.rows[0]).toMatchObject({ hold: true, manual: true, words: undefined });
    expect(cue.reviewed).toBe(true);
  });
});
