import { describe, expect, it } from "vitest";
import { createProject } from "./domain";
import { exportEdl, exportPremiereXml } from "./editDecision";
import { outputRanges } from "./render";

const project = {
  ...createProject(), name: "인터뷰 & <장면>", mediaName: "C:\\private\\원본 & 영상.mp4", duration: 100,
  cuts: [{ id: "pause", start: 2.5, end: 4.25 }],
};

describe("single-source editing interchange", () => {
  it("writes CMX 3600 picture and stereo cuts in retained source order with continuous record time", () => {
    const edl = exportEdl(project, outputRanges(project, true), 24);
    expect(edl).toContain("FCM: NON-DROP FRAME");
    expect(edl.match(/^\d{3} .*$/gm)).toEqual([
      "001  SRC00001 AA/V  C        00:00:00:00 00:00:02:12 00:00:00:00 00:00:02:12",
      "002  SRC00001 AA/V  C        00:00:04:06 00:01:40:00 00:00:02:12 00:01:38:06",
    ]);
    expect(edl.match(/\* FROM CLIP NAME: 원본 & 영상\.mp4/g)).toHaveLength(2);
    expect(edl).not.toContain("private");
  });

  it.each([[23.976, 24, 23], [29.97, 30, 28], [59.94, 60, 56]])(
    "maps %f real frames per second to the nominal non-drop clock",
    (fps, nominal, last) => {
      const ranges = [{ start: 0, end: 60 }];
      const edl = exportEdl(project, ranges, fps);
      expect(edl).toBe(exportEdl(project, ranges, nominal * 1000 / 1001));
      expect(edl).toContain("00:00:59:" + last);
      expect(exportPremiereXml(project, ranges, fps)).toContain("<timebase>" + nominal + "</timebase><ntsc>TRUE</ntsc>");
    },
  );

  it("sums integer source spans without accumulating rounding error across many edits", () => {
    const ranges = Array.from({ length: 100 }, (_, i) => ({ start: i, end: i + .049 }));
    const edl = exportEdl(project, ranges, 30);
    expect(edl).toContain("00:01:39:00 00:01:39:01 00:00:03:09 00:00:03:10");
    expect(exportPremiereXml(project, ranges, 30)).toContain("<duration>100</duration>");
  });

  it("writes linked FCP 7 XML clips sharing one offline source, with no invented path or dimensions", () => {
    const xml = exportPremiereXml(project, outputRanges(project, true), 24);
    expect(xml).toContain('<xmeml version="5">');
    expect(xml).toContain("<name>인터뷰 &amp; &lt;장면&gt;</name><duration>2358</duration>");
    expect(xml).toContain("<name>원본 &amp; 영상.mp4</name>");
    expect(xml.match(/<file id="file-1">/g)).toHaveLength(1);
    expect(xml.match(/<file id="file-1"\/>/g)).toHaveLength(5);
    expect(xml.match(/<track>/g)).toHaveLength(3);
    expect(xml.match(/<clipitem id=/g)).toHaveLength(6);
    expect(xml.match(/<linkclipref>clipitem-4<\/linkclipref>/g)).toHaveLength(3);
    expect(xml.match(/<in>102<\/in><out>2400<\/out>/g)).toHaveLength(3);
    expect(xml.match(/<start>60<\/start><end>2358<\/end>/g)).toHaveLength(3);
    expect(xml).not.toMatch(/pathurl|private|<width>|<height>/);
  });

  it("keeps metadata on a single line and rejects unsupported clocks and invalid intervals", () => {
    const one = [{ start: 0, end: 1 }];
    const edl = exportEdl({ ...project, name: "abc\r\n999 X", mediaName: "abc\u2028999 Y.mp4" }, one, 30);
    expect(edl.match(/^\d{3} /gm)).toHaveLength(1);
    for (const write of [exportEdl, exportPremiereXml]) {
      for (const fps of [0, NaN, 23.8, 120, Infinity]) expect(() => write(project, one, fps)).toThrow();
      for (const fps of [24, 25, 30, 48, 50, 60]) expect(() => write(project, one, fps)).not.toThrow();
      expect(() => write({ ...project, mediaName: null }, one, 25)).toThrow();
      expect(() => write(project, [], 25)).toThrow();
      expect(() => write(project, Array(1000).fill(one[0]), 25)).toThrow();
      for (const [start, end] of [[-1, 5], [3, 2], [0, .001], [0, 101], [0, NaN]])
        expect(() => write(project, [{ start, end }], 25)).toThrow();
      expect(() => write({ ...project, duration: 86400 }, [{ start: 0, end: 86400 }], 25)).toThrow();
    }
  });
});
