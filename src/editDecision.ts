import type { Project } from "./domain";
import type { SourceRange } from "./render";

const REEL = "SRC00001";
const LIMIT = 24 * 60 * 60;

function frameRate(fps: number) {
  // A displayed decimal rate and its exact rational value mean the same thing.
  const fractional = [24, 30, 60].find(n => Math.abs(fps - n * 1000 / 1001) < .0001);
  if (fractional) return { nominal: fractional, actual: fractional * 1000 / 1001, ntsc: true };
  if ([24, 25, 30, 48, 50, 60].includes(fps)) return { nominal: fps, actual: fps, ntsc: false };
  throw new Error("지원하지 않는 프레임 속도입니다.");
}

function singleLine(value: string) {
  return value.replace(/[\p{Cc}\p{Cs}\u2028\u2029\ufffe\uffff]+/gu, " ").trim();
}

/** Source in/out are retained intervals. Round each boundary on the source
 * clock, then sum whole frames so a long sequence never accumulates drift. */
function decisions(project: Project, ranges: readonly SourceRange[], fps: number) {
  const rate = frameRate(fps);
  const frame = (seconds: number) => Math.round(seconds * rate.actual);
  const name = singleLine(project.mediaName?.split(/[\\/]/u).pop() ?? "");
  if (!name || !ranges.length || ranges.length > 999 || !Number.isFinite(project.duration) || project.duration <= 0)
    throw new Error("내보낼 원본 파일과 구간을 확인하세요.");
  let record = 0;
  const edits = ranges.map(({ start, end }) => {
    if (!(start >= 0 && start < end && end <= project.duration + .000001))
      throw new Error("내보낼 원본 파일과 구간을 확인하세요.");
    const sourceIn = frame(start), sourceOut = frame(Math.min(end, project.duration));
    const recordIn = record;
    record += sourceOut - sourceIn;
    if (sourceOut <= sourceIn || Math.max(record, sourceOut) >= LIMIT * rate.nominal)
      throw new Error("한 프레임보다 짧거나 24시간을 넘는 구간은 내보낼 수 없습니다.");
    return { sourceIn, sourceOut, recordIn, recordOut: record };
  });
  return { rate, name, title: singleLine(project.name) || "VOICESUBSEP", edits, duration: record, sourceFrames: frame(project.duration) };
}

/** CMX 3600 NDF. One picture track and two source audio channels per cut.
 * Project times are file-relative, without embedded camera timecode. */
export function exportEdl(project: Project, ranges: readonly SourceRange[], fps: number): string {
  const { rate, name, title, edits } = decisions(project, ranges, fps);
  const timecode = (frames: number) => {
    const seconds = Math.floor(frames / rate.nominal);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frames % rate.nominal]
      .map(v => String(v).padStart(2, "0")).join(":");
  };
  const lines = ["TITLE: " + title, "FCM: NON-DROP FRAME", ""];
  edits.forEach(({ sourceIn, sourceOut, recordIn, recordOut }, index) => {
    const event = String(index + 1).padStart(3, "0");
    const points = [sourceIn, sourceOut, recordIn, recordOut].map(timecode);
    lines.push(event + "  " + REEL + " AA/V  C        " + points.join(" "),
      "* FROM CLIP NAME: " + name, "* SOURCE FILE: " + name, "* FROM FILE: " + name, "");
  });
  return lines.join("\r\n");
}

function xml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Final Cut Pro 7 XML interchange for Premiere. The source is offline by
 * name. Do not invent a file URL, resolution or sample rate when the portable
 * project has none. Every event links its picture and both audio channels. */
export function exportPremiereXml(project: Project, ranges: readonly SourceRange[], fps: number): string {
  const { rate, name, title, edits, duration, sourceFrames } = decisions(project, ranges, fps);
  const timing = "<rate><timebase>" + rate.nominal + "</timebase><ntsc>" + (rate.ntsc ? "TRUE" : "FALSE") + "</ntsc></rate>";
  const code = timing + "<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat>";
  const source = "<name>" + xml(name) + "</name><duration>" + sourceFrames + "</duration>" + timing;
  const file = '<file id="file-1">' + source +
    "<timecode>" + code + "<reel><name>" + REEL + "</name></reel></timecode>" +
    "<media><video/><audio><channelcount>2</channelcount></audio></media></file>";
  const track = (channel: number) => {
    const media = channel === 0 ? "video" : "audio";
    const items = edits.map(({ sourceIn, sourceOut, recordIn, recordOut }, index) => {
      const id = (n: number) => "clipitem-" + (index * 3 + n + 1);
      const links = [0, 1, 2].map(n => "<link><linkclipref>" + id(n) + "</linkclipref></link>").join("");
      return [
        '<clipitem id="' + id(channel) + '">', source,
        "<start>" + recordIn + "</start><end>" + recordOut + "</end>",
        "<in>" + sourceIn + "</in><out>" + sourceOut + "</out>",
        index === 0 && channel === 0 ? file : '<file id="file-1"/>',
        "<sourcetrack><mediatype>" + media + "</mediatype><trackindex>" + (channel || 1) + "</trackindex></sourcetrack>",
        links, "</clipitem>",
      ].join("\n");
    });
    return "<track>\n" + items.join("\n") + "\n</track>";
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>', "<!DOCTYPE xmeml>", '<xmeml version="5">',
    '<sequence id="sequence-1"><name>' + xml(title) + "</name><duration>" + duration + "</duration>",
    timing, "<timecode>" + code + "</timecode>", "<media><video>", track(0),
    "</video><audio>", track(1), track(2), "</audio></media></sequence></xmeml>", "",
  ].join("\n");
}
