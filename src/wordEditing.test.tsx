import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createProject, MAX_CUTS, parseProject, type Caption, type Project } from "./domain";
import { addCut, projectForEditedExport } from "./cuts";
import { buildTranscript, planPhraseCut, selectedPhrase } from "./wordEditing";
import { createProjectSession, editProjectSession, undoProjectSession, redoProjectSession } from "./projectSession";
import { exportAss } from "./subtitle-export";
import { captionAppearance, CaptionOverlay } from "./components/CaptionOverlay";
import { EditorModes, WordEditor } from "./components/WordEditor";
import { I18nProvider } from "./i18n";

function cue(id: string, start: number, text: string): Caption {
  const words = text.split(" ").map((word, i) => ({
    text: i ? " " + word : word, start: start + i, end: start + i + 1,
  }));
  return { id, start, text, end: start + words.length, words, speakerId: null, reviewed: false, reasons: [] };
}
function project(...captions: Caption[]): Project {
  return { ...createProject(1), captions, duration: 12 };
}

describe("word-based editing in source time", () => {
  it("cuts a backwards drag across cues, preserves originals and round trips undo", () => {
    const p = project(cue("b", 4, "기차가 옵니다."), cue("a", 1, "파란 등불"));
    const doc = buildTranscript(p.captions);
    const phrase = selectedPhrase(doc, doc.tokens[2]!, doc.tokens[1]!)!;
    expect(phrase).toMatchObject({ start: 2, end: 5, text: "등불\n기차가" });
    const plan = planPhraseCut(p, doc, phrase);
    expect(plan.extra).toEqual([]);
    const edited = editProjectSession(createProjectSession(p), plan.next);
    const output = projectForEditedExport(parseProject(JSON.stringify(edited.current)));
    expect(output.issues).toEqual([]);
    expect(output.project.duration).toBe(9);
    expect(output.project.captions.map(c => [c.text, c.start])).toEqual([["옵니다.", 2], ["파란", 1]]);
    expect(edited.current.captions).toBe(p.captions);
    expect(undoProjectSession(edited).current).toBe(p);
    expect(redoProjectSession(undoProjectSession(edited)).current.cuts).toHaveLength(1);
    expect(p.cuts).toBeUndefined();
  });
  it("shows all other speech removed by the same clock and blocks partial words", () => {
    const primary = cue("a", 0, "하나 둘 셋 넷");
    const together = cue("b", 1, "겹침");
    const p = project(primary, together);
    const d = buildTranscript(p.captions);
    const phrase = selectedPhrase(d, d.tokens[1]!, d.tokens[1]!)!;
    expect(planPhraseCut(p, d, phrase).extra).toEqual([together]);
    for (const words of [undefined, cue("b", 1.5, "겹침").words]) {
      const other = { ...cue("b", 1.5, "겹침"), words };
      const blocked = project(primary, other);
      const doc = buildTranscript(blocked.captions);
      const word = doc.tokens[1]!;
      expect(() => planPhraseCut(blocked, doc, selectedPhrase(doc, word, word)!)).toThrow(/범위/);
    }
  });
  it("never skips unknown alignment while forming a multi-row phrase", () => {
    const gap = { ...cue("b", 1, "둘"), words: undefined };
    const doc = buildTranscript([cue("a", 0, "하나"), gap, cue("c", 2, "셋")]);
    expect(selectedPhrase(doc, doc.tokens[0]!, doc.tokens[1]!)).toBeNull();
  });
  it("offers only suggestions and respects speaker boundaries, pauses and punctuation", () => {
    const d = buildTranscript([cue("a", 0, "음, 하자 하자!"), cue("b", 3, "하자"),
      { ...cue("c", 4, "하자"), speakerId: "speaker-1" }, { ...cue("d", 6, "하자"), speakerId: "speaker-1" }]);
    expect(d.tokens.map(t => t.suggestion)).toEqual(["filler", null, "repeat", null, null, null]);
  });
  it("applies the same limits to manual and word cuts", () => {
    const p = project();
    for (const range of [[0, 0], [-1, 2], [3, Infinity], [0, 13], [0, 12]] as const)
      expect(() => addCut(p, range[0], range[1])).toThrow();
    p.cuts = Array.from({ length: MAX_CUTS }, (_, i) => ({ id: String(i), start: 1, end: 2 }));
    expect(() => addCut(p, 3, 4)).toThrow(/200/);
  });
});

describe("word display", () => {
  it("renders opt-in active words on the half-open source clock, preserving text", () => {
    const caption = cue("a", .5, "첫째 둘째");
    const html = (time: number | null) => renderToStaticMarkup(<CaptionOverlay
      entries={[captionAppearance(caption, undefined, "A", time)]}/>);
    expect(html(null)).not.toContain("spoken-word");
    expect(html(1.5)).toMatch(/첫째 <span class="spoken-word"[^>]*>둘째<\/span>/);
    expect(html(2.5)).not.toContain("spoken-word");
  });
  it("exports literal text safely and limits transforms to verified alignment", () => {
    const c = cue("a", 1, "입력{\\pos(1,1)} 둘");
    const p = project(c);
    expect(exportAss(p)).not.toContain("\\t(");
    const result = exportAss(p, true);
    expect(result).toContain("\\t(1000,1001,\\1c");
    expect(result).not.toContain("{\\pos(1,1)}");
    expect(result.match(/\\t\(/g)).toHaveLength(4);
    p.captions[0] = { ...c, text: "바뀐 자막" };
    expect(exportAss(p, true)).toEqual(exportAss(p));
  });
  it("shows all three modes and falls back to ordinary captions without timestamps", () => {
    const noop = () => {};
    const p = project({ ...cue("a", 1, "옛 자막"), words: undefined });
    const html = renderToStaticMarkup(<I18nProvider>
      <EditorModes mode="script" onChange={noop}/>
      <WordEditor mode="script" project={p} videoRef={createRef()} highlight setHighlight={noop}
        file={null} time={1} selected="a" setSelected={noop} reveal={null} playRange={noop} stopRange={noop}
        editCaption={noop} playEdited={noop} seek={noop} update={noop} playing={false} repeating={false} onError={noop}/>
    </I18nProvider>);
    for (const text of ["자막", "단어", "대본", "옛 자막", "단어 시간이 없거나"]) expect(html).toContain(text);
    expect(html).not.toContain("data-rank");
  });
});
