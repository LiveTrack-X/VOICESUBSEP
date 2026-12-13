import { describe, expect, it } from "vitest";
import { activeWord, createPlaybackIndex, displayWords } from "./captionPlayback";
import type { Caption } from "./domain";
import { placementAt } from "./components/useCaptionPlacement";
import { buildTranscript, excludedRanks } from "./wordEditing";

function caption(id: string, start: number, end: number, text = "안녕"): Caption {
  return { id, start, end, text, speakerId: "s", reasons: [], reviewed: false, words: [{ start, end, text }] };
}

describe("indexed playback", () => {
  it("preserves input order with selection priority for overlapping cues, gaps and seeks", () => {
    const list = Array.from({ length: 300 }, (_, i) => caption(String(i), (i * 13) % 57, (i * 13) % 57 + 1));
    list.splice(19, 0, caption("long", 1, 100));
    const activeAt = createPlaybackIndex(list);
    for (const t of [5, 5.999, 15, 8, 8.1, 1, 0, -1, 99, 100]) {
      const expected = list.filter(c => c.start <= t && t < c.end)
        .sort((a, b) => Number(b.id === "long") - Number(a.id === "long")).slice(0, 4);
      expect(activeAt(t, "long")).toEqual(expected);
    }
    expect(activeAt(null)).toEqual([]);
    expect(createPlaybackIndex([])(42)).toEqual([]);
  });
  it("uses half-open word times and never paints gaps", () => {
    const cue = caption("a", 0, 4, "a b");
    cue.words = [{ start: .1, end: 1, text: "a" }, { start: 2, end: 3, text: " b" }];
    const words = displayWords(cue);
    expect(displayWords(cue)).toBe(words);
    expect([0, .1, 1, 1.3, 2, 2.9, 3].map(time => activeWord(words, time)?.text))
      .toEqual([undefined, "a", undefined, undefined, "b", "b", undefined]);
    expect(displayWords({ ...cue, text: "수정" })).toEqual([]);
  });
});

describe("transcript cache", () => {
  it("marks complete exclusions for simultaneous voices without hiding partial words", () => {
    const doc = buildTranscript([caption("a", 0, 9), caption("b", 1, 1.5), caption("c", 1.2, 2), caption("d", 6, 8)]);
    expect([...excludedRanks(doc.tokens, [{ id: "first", start: 1, end: 1.5 }, { id: "last", start: 5, end: 8 }])])
      .toEqual([1, 3]);
  });
  it("reuses unchanged rows but reevaluates repetition at an edited boundary", () => {
    const a = caption("a", 0, 1), b = caption("b", 1, 2), c = caption("c", 2, 3);
    const before = buildTranscript([a, b, c]);
    expect(before.tokens[1]?.suggestion).toBe("repeat");
    const next = buildTranscript([caption("a", 0, 1, "다른"), b, c]);
    expect(next.tokens[1]?.suggestion).toBeNull();
    expect(next.rows[2]).toBe(before.rows[2]);
    expect(next.tokens[2]).toBe(before.tokens[2]);
    expect(before.tokens[1]?.suggestion).toBe("repeat");
    const restored = buildTranscript([a, b, c]);
    expect(restored.tokens[1]?.suggestion).toBe("repeat");
  });
  it("recomputes downstream ranks if earlier words or rows are inserted", () => {
    const first = caption("a", 0, 1), last = caption("b", 2, 3);
    const initial = buildTranscript([first, last]);
    const expanded = buildTranscript([{ ...first, text: "하나 둘",
      words: [{ start: 0, end: .5, text: "하나" }, { start: .5, end: 1, text: "둘" }] }, last]);
    expect(initial.tokens[1]).toMatchObject({ rank: 1, row: 1 });
    expect(expanded.tokens[2]).toMatchObject({ rank: 2, row: 1 });
    const split = buildTranscript([first, caption("c", 1, 2), last]);
    expect(split.tokens[2]).toMatchObject({ rank: 2, row: 2 });
  });
});

describe("caption placement", () => {
  const bounds = { left: 70, top: 40, width: 600, height: 300 };
  const point = { x: 300, y: 250 };
  it("ignores clicks, tiny moves and releases outside the preview", () => {
    for (const [x, y] of [[300, 250], [301, 252], [670, 100], [100, 340], [69, 100], [300, 39]])
      expect(placementAt(point, x, y, bounds)).toBeNull();
  });
  it("maps all nine anchor cells including exact boundaries", () => {
    for (const [i, position] of ["top", "middle", "bottom"].entries()) {
      for (const [j, align] of ["left", "center", "right"].entries())
        expect(placementAt(point, 70 + 200 * j, 40 + 100 * i, bounds)).toEqual({ position, align });
    }
  });
});
