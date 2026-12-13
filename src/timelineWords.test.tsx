import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProject, parseProject, type Caption, type Project } from "./domain";
import { createProjectSession, editProjectSession, undoProjectSession, redoProjectSession } from "./projectSession";
import { projectForEditedExport } from "./cuts";
import { I18nProvider } from "./i18n";
import { TimelineGaps } from "./components/TimelineGaps";
import { applySpeechGaps, dragCaptionEdge, speechGaps, timelineWords, visibleTimelineWords } from "./timelineWords";

function cue(id: string, start: number, end: number, text = id): Caption {
  return { id, start, end, text, speakerId: "speaker-1", reasons: [], reviewed: true, words: [{ start, end, text }] };
}
function recording(captions: Caption[]): Project { return { ...createProject(2), duration: 10, captions }; }

describe("zoomed timeline and word snapping", () => {
  it("finds visible words even across overlapping cues and ignores stale text", () => {
    const track = timelineWords([cue("C", 3, 4), cue("B", 2, 2.5), cue("A", 1, 5), { ...cue("D", 2, 6), text: "changed" }]);
    expect(visibleTimelineWords(track, 2.5, 3).map(w => w.captionId)).toEqual(["A"]);
    expect(visibleTimelineWords(track, 3.4, 3.5).map(w => w.captionId)).toEqual(["A", "C"]);
    expect(visibleTimelineWords(track, 5, 8)).toEqual([]);
  });

  it("snaps to a real nearby boundary, protects the aligned words and otherwise leaves free dragging available", () => {
    const caption = { ...cue("A", 1.234, 2.456), start: 1, end: 3 };
    const track = timelineWords([caption, cue("next", 3.214, 4)]);
    expect(dragCaptionEdge(caption, "end", 3.18, 10, .01, track).end).toBe(3.214);
    expect(dragCaptionEdge(caption, "end", 3.18, 10, .001, track).end).toBe(3.18);
    expect(dragCaptionEdge(caption, "end", 3.5, 10, 2, track).end).toBe(3.5);
    expect(dragCaptionEdge(caption, "start", 1.65, 10, .01, track)).toMatchObject({ start: 1.234, words: caption.words });
    expect(dragCaptionEdge(caption, "start", 1.65, 10, .01).words).toBeUndefined();
  });
});

describe("reviewed pause exclusions", () => {
  const project = recording([{
    ...cue("speech", .5, 8, "첫 둘 셋"),
    words: [{ text: "첫", start: .5, end: 1 }, { text: "둘", start: 3, end: 3.5 }, { text: "셋", start: 6, end: 8 }],
  }]);
  const gaps = speechGaps(project, 1, .15);

  it("measures only internal gaps between known words and leaves padding on both ends", () => {
    expect(gaps).toEqual([
      { start: 1.15, end: 2.85, before: "첫", after: "둘" },
      { start: 3.65, end: 5.85, before: "둘", after: "셋" },
    ]);
    expect(speechGaps(project, 2.5, .15)).toEqual(gaps.slice(1));
    expect(speechGaps({ ...project, cuts: [{ id: "old", start: 2, end: 2.3 }] }, 1, .15)).toEqual(gaps.slice(1));
    expect(speechGaps({ ...project, captions: project.captions.map(c => ({ ...c, words: undefined })) }, 1, .15)).toEqual([]);
  });

  it("protects other voices, unaligned cues and nested intervals", () => {
    const source = recording([
      ...project.captions, { ...cue("unknown", 4, 5), words: undefined },
      { ...cue("other", .6, 2.5), speakerId: "speaker-2" }, cue("nested", 1.2, 1.3),
    ]);
    expect(speechGaps(source, 1, .1)).toEqual([]);
    expect(speechGaps(source, .5, .1)).toEqual([{ start: 2.6, end: 2.9, before: "other", after: "둘" }]);
  });

  it("applies only selected gaps in one undo without mutating the original captions or losing export alignment", () => {
    const before = JSON.stringify(project);
    expect(applySpeechGaps(project, project, gaps, new Set())).toBe(project);
    expect(applySpeechGaps(project, project, gaps, new Set([1])).cuts).toEqual([expect.objectContaining({ start: 3.65, end: 5.85 })]);
    const edited = editProjectSession(createProjectSession(project), p => applySpeechGaps(p, project, gaps, new Set([0, 1])));
    expect(edited.past).toHaveLength(1);
    expect(edited.current.captions).toBe(project.captions);
    expect(parseProject(JSON.stringify(edited.current)).cuts).toHaveLength(2);
    expect(projectForEditedExport(edited.current).issues).toEqual([]);
    expect(projectForEditedExport(edited.current).project.captions.map(c => c.text)).toEqual(["첫", "둘", "셋"]);
    const undone = undoProjectSession(edited);
    expect(undone.current).toBe(project);
    expect(redoProjectSession(undone).current.cuts).toHaveLength(2);
    expect(JSON.stringify(project)).toBe(before);
  });

  it("rejects stale reviews, invalid selections and changes that would break subtitle export", () => {
    expect(() => applySpeechGaps({ ...project }, project, gaps, new Set([0]))).toThrow();
    expect(() => applySpeechGaps(project, project, gaps, new Set([0, 2]))).toThrow();
    const mismatch = recording([{ ...project.captions[0], text: "첫둘 셋" }]);
    expect(() => applySpeechGaps(mismatch, mismatch, speechGaps(mismatch, 1, .15), new Set([0]))).toThrow();
    expect(project.cuts).toBeUndefined();
  });

  it("opens with all proposals unchecked and no playback, preview or edits", () => {
    const update = vi.fn(), preview = vi.fn();
    const html = renderToStaticMarkup(<I18nProvider><TimelineGaps current={project} source={project}
      update={update} previewRange={preview} onClose={vi.fn()}/></I18nProvider>);
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain("checked=");
    expect(html).toContain('disabled="">선택한 공백 제외');
    expect(update).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
});
