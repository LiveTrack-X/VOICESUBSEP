import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WordWaveform } from "./components/WordWaveform";
import type { Caption } from "./domain";
import { I18nProvider } from "./i18n";
import type { MediaSource } from "./mediaSource";

const cue: Caption = {
  id: "cue", start: 11, end: 13, text: "첫 번째 단어", speakerId: null, reasons: [], reviewed: false,
  words: [
    { text: "첫", start: 11, end: 11.3 },
    { text: " 번째", start: 11.5, end: 12 },
    { text: " 단어", start: 12.1, end: 12.5 },
  ],
};

function render(last = 1, file: MediaSource | null = null, caption = cue, time = 12) {
  return renderToStaticMarkup(<I18nProvider>
    <WordWaveform caption={caption} first={1} last={last} time={time} file={file}
      onRetime={() => {}} onSeek={() => {}}/>
  </I18nProvider>);
}

describe("word timing controls", () => {
  it("keeps word handles available offline with bounds from the adjacent words", () => {
    const html = render();
    expect(html.match(/role="slider"/g)).toHaveLength(2);
    expect(html).toContain('aria-valuemin="11.3"');
    expect(html).toContain('aria-valuemax="12.1"');
    expect(html).toContain("00:00:11.500 – 00:00:12.000");
    expect(html).toContain('class="word-wave-now" style="left:50%"');
    expect(html).not.toContain("파형 불러오기");
    expect(html).not.toContain("<path");
  });

  it("highlights the full multi-word range without exposing single-word handles", () => {
    const html = render(2, null, cue, 8);
    expect(html).toContain('class="word-wave-region" style="left:25%;width:50%"');
    expect(html).not.toContain('role="slider"');
    expect(html).not.toContain("word-wave-now");
  });

  it("waits for opt-in before loading raw media and hides controls for stale timing", () => {
    const file = new File(["audio"], "audio.wav");
    expect(render(1, file)).toContain("단어 파형 불러오기");
    expect(render(1, file, { ...cue, text: "수정된 자막" })).toBe("");
    expect(render(3, file)).toBe("");
  });

  it("limits detail to the selected neighborhood in a very long merged caption", () => {
    const file = new File(["audio"], "audio.wav");
    const longCue = { ...cue, end: 80, words: cue.words!.map((word, i) => i === 2 ? { ...word, start: 79, end: 80 } : word) };
    expect(render(1, file, longCue)).toContain("단어 파형 불러오기");
    const range = render(2, file, longCue);
    expect(range).toContain("30초 이내");
    expect(range).not.toContain("단어 파형 불러오기");
  });
});
