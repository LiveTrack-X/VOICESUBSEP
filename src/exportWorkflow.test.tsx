import { describe, expect, it } from "vitest";
import { createProject, exportSrt, parseProject, type Project } from "./domain";
import { exportAss } from "./subtitle-export";
import { comparePosition, renderedProject, frameMatchedProject, outputRanges, trialRanges } from "./render";
import { buildKeepSpans } from "./cuts";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "./i18n";
import { CaptionOnlyExports } from "./components/CaptionOnlyExports";
import { initialSettings, prepareSidecars, renderRequest, burnText } from "./renderSetup";
import type { MediaInfo } from "./api";
import { emptyAudioMix } from "./audioMixer";

function session(): Project {
  return { ...createProject(1), schemaVersion: 2, duration: 5.8, mediaName: "테스트.mp4",
    cuts: [{ id: "exclude", start: .96, end: 1.44 }],
    captions: [{ id: "c", start: .08, end: 2, text: "파란 등불이 조용한 창문", reviewed: false, reasons: [], speakerId: "speaker-1",
      words: [{ text: "파란", start: .08, end: .48 }, { text: " 등불이", start: .48, end: .96 },
        { text: " 조용한", start: .96, end: 1.44 }, { text: " 창문", start: 1.44, end: 2 }] }] };
}
const actual = [{ start: 0, end: 29/30 }, { start: 43/30, end: 5.8 }];
describe("subtitle extraction remains independent of video output", () => {
  it("saves source subtitles with no media, preflight, or edits to the source clock", () => {
    const p = session();
    const saved = JSON.stringify(p);
    expect(exportSrt(p)).toContain("00:00:00,080 --> 00:00:02,000");
    expect(exportSrt(p)).toContain("파란 등불이 조용한 창문");
    expect(exportAss(p)).toContain("파란 등불이 조용한 창문");
    const noTiming = parseProject(saved);
    delete noTiming.captions[0]!.words;
    expect(exportSrt(noTiming)).toEqual(exportSrt(p));
    expect(renderedProject(noTiming, actual).issues).toHaveLength(1);
    expect(JSON.stringify(p)).toBe(saved);
  });
  it("keeps separate original and edited output even for the same project", () => {
    const p = session();
    expect(outputRanges(p, false)).toEqual([{start:0,end:5.8}]);
    const edited = renderedProject(p,outputRanges(p,true));
    expect(edited.issues).toHaveLength(0);
    expect(exportSrt(edited.project)).not.toContain("조용한");
    expect(exportSrt(p)).toContain("조용한");
  });
});
describe("optional media workflow",()=>{
  const media:MediaInfo={id:"f".repeat(32),sha256:"d".repeat(64),bytes:1200,name:"원본.mp4",
    hasVideo:true,url:"/local.mp4",duration:5.8,audioTracks:[{index:1,label:"Track",channels:2}],frameRate:25};
  function connected(){
    const p=session();
    p.mediaIdentity={sha256:media.sha256!,bytes:media.bytes!};
    return p;
  }
  it("leaves both edited caption downloads enabled for a disconnected cut project",()=>{
    const p=session();
    const render=()=>renderToStaticMarkup(<I18nProvider><CaptionOnlyExports project={p}/></I18nProvider>);
    expect(render()).toContain("편집본 SRT 저장");
    expect(render()).toContain("편집본 ASS 저장");
    expect(render()).not.toContain("disabled");
    delete p.captions[0]!.words;
    expect(render()).toContain("disabled");
    expect(exportSrt(p)).toContain("조용한");
  });
  it("builds the proxy from the full original without enabling a mix or separation",()=>{
    const p=connected(), saved=JSON.stringify(p);
    const plan=renderRequest(p,media,{...initialSettings,edited:false,track:1,resolution:"720p",encoder:"auto"});
    expect(plan.body).toMatchObject({keepRanges:[{start:0,end:5.8}],audioTrack:1,mediaId:media.id,cutFadeMs:0,
      normalizeAudio:false,encoder:"auto",resolution:"720p",vocalModel:null});
    expect(plan.body).not.toHaveProperty("subtitleAss");
    expect(JSON.stringify(p)).toEqual(saved);
    expect(()=>renderRequest(p,{...media,sha256:"c".repeat(64)},initialSettings)).toThrow();
    expect(()=>renderRequest(p,{...media,duration:7},initialSettings)).toThrow();
  });
  it("applies a saved mix to cuts after relinking the original by hash",()=>{
    const p=connected();
    p.audioMix={...emptyAudioMix(),tracks:[{mediaId:"a".repeat(32),id:"voice",name:"Mixed",
      sha256:media.sha256!,muted:false,audioTrack:1,gainDb:-3,offsetSeconds:.1}]};
    const plan=renderRequest(p,media,{...initialSettings,track:"mix",cutFadeMs:8,normalizeAudio:true});
    expect(plan.url).toBe("/api/audio-mixes");
    expect(plan.body).toMatchObject({tracks:[{mediaId:media.id,gainDb:-3,offsetSeconds:.1}],
      videoMediaId:media.id,normalizeAudio:true,keepRanges:outputRanges(p,true),cutFadeMs:8});
    expect(plan.body).not.toHaveProperty("vocalModel");
    expect(p.audioMix.tracks[0]!.mediaId).toBe("a".repeat(32));
  });
  it("makes effects on a portrait canvas only for aligned words and a supported encoder",()=>{
    const p=connected();
    const check={width:1080,height:1920,duration:5.33333,frameRate:30,keepRanges:actual,
      estimatedBytes:100,freeBytes:1200,warnings:[],canBurnSubtitles:true};
    const output=prepareSidecars(p,outputRanges(p,true),actual,30).matched!;
    const pop=burnText(output,check,"pop");
    expect(pop).toContain("PlayResX: 1080");
    expect(pop).toContain("PlayResY: 1920");
    expect(pop).toContain("\\fscx114");
    expect(pop).not.toContain("조용한");
    expect(burnText(output,check,"karaoke")).not.toEqual(burnText(output,check,"words"));
    for (const c of output.captions)delete c.words;
    expect(burnText(output,check,"pop")).toEqual(burnText(output,check,"normal"));
    expect(()=>burnText(output,{...check,canBurnSubtitles:false},"normal")).toThrow();
    expect(exportAss(p)).toContain("PlayResX: 1920");
  });
});
describe("frame-aware render preflight", () => {
  it("keeps A/B playback on the same word across cuts and within a trial excerpt",()=>{
    const clips=[{start:30,end:32},{start:33.5,end:40}];
    expect(comparePosition(33,clips,false)).toBe(2);
    expect(comparePosition(2,clips,true)).toBe(33.5);
    expect(comparePosition(35,clips,false)).toBe(3.5);
    expect(comparePosition(3.5,clips,true)).toBe(35);
    expect(comparePosition(10,clips,false)).toBe(0);
    expect(comparePosition(9,clips,true)).toBe(40);
  });
  it("offers an output-only caption repair for a frame-rounded Korean word cut", () => {
    const p = session(), saved = JSON.stringify(p);
    expect(renderedProject(p, actual).issues[0]?.reason).toBe("cut_through_word");
    const repaired = frameMatchedProject(p, outputRanges(p,true), actual, 30)!;
    expect(repaired.captions.map(c=>c.text)).toEqual(["파란 등불이", "창문"]);
    expect(repaired.captions[1]!.words![0]!.start).toBeCloseTo(.973334);
    expect(repaired.captions[1]!.words![0]!.end).toBeCloseTo(1.533334);
    expect(exportSrt(repaired)).not.toContain("조용한");
    expect(exportAss(repaired,true)).not.toContain("조용한");
    expect(JSON.stringify(p)).toBe(saved);
  });
  it("won't hide a real partial word or approve a different cut", () => {
    const p = session();
    expect(frameMatchedProject(p,outputRanges(p,true),[{start:0,end:.9},actual[1]!],30)).toBeNull();
    p.cuts![0]!.start=.963;
    expect(frameMatchedProject(p,outputRanges(p,true),actual,30)).toBeNull();
    expect(frameMatchedProject(p,outputRanges(p,true),actual,0)).toBeNull();
  });
  it("keeps the cut when testing a short passage from long source media", () => {
    const p = session();p.duration=800;p.cuts=[{id:"a",start:85,end:112}];
    const spans=buildKeepSpans(p.cuts,p.duration);
    const result=trialRanges(p,outputRanges(p,true),85);
    expect(result).toHaveLength(2);
    expect(result[0]!.end).toBe(spans[0]!.sourceEnd);
    expect(result[1]!.start).toBe(spans[1]!.sourceStart);
    expect(result.reduce((sum,r)=>sum+r.end-r.start,0)).toBeLessThanOrEqual(10);
  });
});
