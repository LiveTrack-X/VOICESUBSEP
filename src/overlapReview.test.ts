import { describe, expect, it } from "vitest";
import { createProject, exportSrt, parseProject, serializeProject, projectFor050, type Caption, type Project } from "./domain";
import { fitSpeakerEvidence } from "./speakerEvidenceBudget";
import { addCut, projectForEditedExport } from "./cuts";
import { candidateRows, chooseFresh, activityPair, firstOverlap, withSourceDuration, markOverlap, nextOverlap, overlapQueue, recoveryWindow, voiceProposal } from "./overlapReview";
import { parseOverlapResult, type OverlapResult, appendOverlapCandidates } from "./speechTools";

const cue = (id: string, text: string, start=2,end=3):Caption =>
  ({id,text,start,end,speakerId:null,reasons:["overlap","unassigned"],reviewed:false});

function sample(): Project {
  const project = createProject(3);
  const speakerIds = project.speakers.slice(0,2).map(s=>s.id);
  return {...project, duration:60, captions:[cue("one","한 번만요!")], overlapReview:{audioTrack:3,ranges:[
    {start:2,end:3,speakerIds},{start:10,end:11,speakerIds:project.speakers.map(s=>s.id)},
    {start:50,end:52,speakerIds},
  ]}};
}

function result(): OverlapResult {
  const job = "/api/speech-tools/jobs/"+"d".repeat(32)+"/audio/";
  return {mediaId:"a".repeat(32),audioTrack:3,sourceIdentity:{sha256:"b".repeat(64),bytes:100},warnings:[],
    model:"speechbrain/sepformer-wsj02mix",revision:"3a2826343a10e2d2e8a75f79aeab5ff3a2473531",
    start:1,end:5,originalUrl:job+"original.wav",streams:[
      {index:0,audioUrl:job+"stream-1.wav",captions:[cue("a","한번만요"),cue("b","다음 대사",3.6,4)]},
      {index:1,audioUrl:job+"stream-2.wav",captions:[cue("c","새로운 대사"),cue("d","한 번만요?")]},
    ]};
}

describe("review detected speech independently of the transcript", () => {
  it("round-trips progress, retains original exports and resets derived clocks", () => {
    const p = sample(), original = serializeProject(p), q = overlapQueue(p)!;
    const changed = markOverlap(p, q, 0, "checked");
    const loaded = parseProject(serializeProject(changed));
    expect(loaded.overlapReview!.ranges[0].status).toBe("checked");
    expect(nextOverlap(loaded.overlapReview!,0,true)).toBe(2);
    expect(nextOverlap(loaded.overlapReview!,0,false)).toBe(1);
    expect(nextOverlap(loaded.overlapReview!,2,true)).toBe(-1);
    expect(serializeProject(p)).toBe(original);
    expect(exportSrt(loaded)).toBe(exportSrt(p));
    expect(projectForEditedExport(addCut(loaded,30,40,"cut")).project.overlapReview).toBeUndefined();
    expect(markOverlap(changed, changed.overlapReview!,0,undefined).overlapReview).toEqual(q);
  });
  it("uses unresolved flags for legacy projects and never infers the old track", () => {
    const p = sample(); delete p.overlapReview;
    p.captions.push({...cue("finished","done"),reviewed:true}, {...cue("safe","ok"),reasons:[]});
    const queue = overlapQueue(p)!;
    expect(queue.audioTrack).toBeNull();
    expect(queue.ranges).toHaveLength(1);
    expect(parseProject(serializeProject(markOverlap(p,queue,0,"deferred"))).overlapReview?.legacy).toBe(true);
  });
  it("keeps padding within the media and leaves sub-two-second and three-party audio for listening", () => {
    const span = (start:number,end:number, count=2) => ({start,end,speakerIds:Array.from({length:count},(_,i)=>String(i))});
    expect(recoveryWindow(span(0,.1),60)).toEqual({start:0,end:2});
    expect(recoveryWindow(span(59.9,60),60)).toEqual({start:58,end:60});
    expect(recoveryWindow(span(10,28),60)).toEqual({start:9,end:29});
    expect(recoveryWindow(span(0,.5),1)).toBeNull();
    expect(recoveryWindow(span(1,4,3),60)).toBeNull();
    expect(recoveryWindow(span(0,24),60)).toBeNull();
  });
  it("bounds optional metadata and protects primary text when storage is tight", () => {
    const p=sample(), q=p.overlapReview!, r=q.ranges[0];
    for(const bad of [{...q,audioTrack:-1},{...q,rawAudio:"x"},{...q,ranges:[{...r,status:"invalid"}]},
      {...q,ranges:[{...r,speakerIds:["a","b"]}]},{...q,ranges:[{...r,start:4}]},
      {...q,ranges:[{...r,end:61}]},{...q,ranges:[r,r]},{...q,ranges:Array(5001).fill(r)}]){
      expect(()=>parseProject(JSON.stringify({...p,overlapReview:bad}))).toThrow();
    }
    const plain={...p,overlapReview:undefined};
    const fitted=fitSpeakerEvidence(p,new TextEncoder().encode(JSON.stringify(plain)).length);
    expect(fitted.project.captions).toEqual(p.captions);
    expect(fitted.project.overlapReview).toBeUndefined();
    expect(fitted.reduced).toBe(true);
    expect(fitted.reviewOmitted).toBe(true);
  });
});

describe("candidate review", () => {
  it("marks existing text, simultaneous leakage and padding separately, never touching the originals", () => {
    const p=sample(), r=result(), original=serializeProject(p);
    const rows=candidateRows(p,r,p.overlapReview!.ranges[0]);
    expect(rows.map(x=>x.issue)).toEqual(["existing","context",null,"existing"]);
    expect(Object.keys(chooseFresh(rows))).toEqual(["1:c"]);
    expect(serializeProject(p)).toBe(original);
    r.streams[0].captions=[cue("z","새로운 대사")];
    const pair=candidateRows(p,r);
    expect(pair.slice(0,2).map(x=>x.issue)).toEqual(["pair","pair"]);
    expect(chooseFresh(pair)).toEqual({});
  });
  it("spots partial repeats across punctuation, neighboring originals and small transcription errors", () => {
    const p=sample(), r=result();
    p.captions=[cue("old","지금 여기로",2,2.5),cue("old2","빨리 오세요!",2.5,3)];
    r.streams[0].captions=[cue("a","지금여기로 빨리오세오")];
    r.streams[1].captions=[cue("b","빨리 오세요"),cue("no","빨리 오세요",4,5)];
    expect(candidateRows(p,r).map(x=>x.issue)).toEqual(["similar","existing",null]);
  });
  it("protects brief answers and does not permanently suppress repeated phrases at different times", () => {
    const p=sample(), r=result(); p.captions=[cue("k","네 안녕하세요")];
    r.streams[0].captions=[cue("yes","네",2.8,3)];
    r.streams[1].captions=[cue("same","네 안녕하세요",4,5)];
    expect(candidateRows(p,r).every(x=>x.issue===null)).toBe(true);
  });
  it("accepts only strong, distinct acoustic suggestions for registered identities", () => {
    const r=result(), ids=["x","y"];
    const match={scores:[{speakerId:"x",similarity:.91},{speakerId:"y",similarity:.55}],recommendedSpeakerId:"x",reason:"candidate"};
    r.streams[0].voiceMatch=match;
    expect(voiceProposal(parseOverlapResult(r),0,ids)).toBe("x");
    expect(voiceProposal(r,0,["x"])).toBeNull();
    expect(voiceProposal(r,0,ids,["y","z"])).toBeNull();
    r.streams[1].voiceMatch=match;
    expect(voiceProposal(r,0,ids)).toBeNull();
    delete r.streams[1].voiceMatch;
    for (const score of [.65,.80]) {
      match.scores[0].similarity=score;
      match.scores[1].similarity=score-.1;
      expect(voiceProposal(r,0,ids)).toBeNull();
    }
    match.scores[0].similarity=1.2;
    expect(()=>parseOverlapResult(r)).toThrow();
  });
});

it("allows only the exact locally selected separator and revision pair",()=>{
  const moss={...result(),model:"alibabasglab/MossFormer2_SS_16K",revision:"407cb030cd66340918ebb6c8cc63b18f8592cdbe"};
  expect(parseOverlapResult(moss,"mossformer2").model).toBe(moss.model);
  expect(()=>parseOverlapResult(result(),"mossformer2")).toThrow();
  expect(()=>parseOverlapResult(moss,"sepformer")).toThrow();
  expect(()=>parseOverlapResult({...moss,revision:result().revision})).toThrow();
  expect(()=>parseOverlapResult({...moss,model:"untrusted"})).toThrow();
});

import { eligibleVoiceLines, suggestVoiceReference } from "./voiceReferences";
it("indexes single-speaker references and targets without a quadratic overlap scan",()=>{
  const p=sample();
  p.mediaIdentity={sha256:"c".repeat(64),bytes:9};
  p.duration=80000;
  delete p.overlapReview; // Exercise caption-vs-caption overlap only in this fixture.
  let reads=0;
  p.captions=Array.from({length:14400},(_,i)=>({...cue("c"+i,"대사",i*5,i*5+4),
    get start(){ reads++; return i*5; },
    speakerId:i%2===0?"speaker-1":null,reviewed:i%2===0,reasons:[]}));
  p.captions.push({...cue("cross","겹침",7,11),speakerId:"speaker-2",reviewed:true,reasons:[]});
  const {references,targets}=eligibleVoiceLines(p);
  expect(references).toHaveLength(7199);
  expect(targets).toHaveLength(7199);
  expect(reads).toBeLessThan(1000000);
  expect(eligibleVoiceLines({...p,mediaIdentity:undefined}).references).toEqual([]);
});
it("never offers an isolated caption as a voice reference during a known detection, even if the other ASR line is missing",()=>{
  const p=sample();
  p.mediaIdentity={sha256:"c".repeat(64),bytes:9};
  p.captions=[{...cue("solo","목소리",1,5),speakerId:p.speakers[0].id,reviewed:true,reasons:[]}];
  expect(eligibleVoiceLines(p).references).toEqual([]);
});

it("requires reopening a completed segment before changing its outcome",()=>{
  const p=sample(), q=p.overlapReview!;
  const added=markOverlap(p,q,0,"added");
  expect(()=>markOverlap(added,added.overlapReview!,0,"checked")).toThrow();
  const reopen=markOverlap(added,added.overlapReview!,0,undefined);
  expect(markOverlap(reopen,reopen.overlapReview!,0,"deferred").overlapReview?.ranges[0].status).toBe("deferred");
});

it("resumes pending work before deferred work, and preserves valid review progress on media reconnection",()=>{
  const p=sample(), queue=p.overlapReview!;
  queue.ranges[0].status="checked";
  queue.ranges[1].status="deferred";
  expect(firstOverlap(queue)).toBe(2);
  queue.ranges[2].status="added";
  expect(firstOverlap(queue)).toBe(1);
  const restored=parseProject(serializeProject(withSourceDuration(p,51.99)));
  expect(restored.overlapReview!.ranges[2]).toMatchObject({status:"added",end:51.99});
  expect(restored.captions).toEqual(p.captions);
  expect(withSourceDuration(p,50).overlapReview?.ranges).toHaveLength(2);
  expect(withSourceDuration(p,2).overlapReview).toBeUndefined();
  expect(withSourceDuration(p,61).overlapReview).toBe(queue);
});

it("exports a 0.5.0 copy without review metadata and keeps accepted text, words and current progress",()=>{
  const p=sample();
  p.captions.push({...cue("overlap-new","반가워요"),speakerId:"speaker-1",words:[{start:2,end:3,text:"반가워요"}]});
  const current=markOverlap(p,p.overlapReview!,0,"added");
  const original=serializeProject(current);
  const copy=projectFor050(current);
  expect(copy).not.toHaveProperty("overlapReview");
  const reopened=parseProject(serializeProject(copy));
  expect(reopened.captions).toEqual(current.captions);
  expect(exportSrt(reopened)).toEqual(exportSrt(current));
  expect(current.overlapReview!.ranges[0].status).toBe("added");
  expect(serializeProject(current)).toEqual(original);
});

it("rejects stale tracks, wrong source windows, padding-only words and already completed applications",()=>{
  const p=sample(), r=result(), queue=p.overlapReview!;
  r.end=4;
  p.mediaIdentity=r.sourceIdentity;
  const snapshot={project:p,session:1,mediaId:r.mediaId,audioTrack:3,sourceIdentity:r.sourceIdentity};
  const apply=(captionId:string,index=0)=>appendOverlapCandidates(p,snapshot,1,r,
    [{streamIndex:0,captionId,speakerId:null}],{queue,index});
  expect(()=>apply("b")).toThrow();
  expect(()=>apply("a",2)).toThrow();
  expect(()=>apply("a",12)).toThrow();
  queue.audioTrack=2;
  expect(()=>apply("a")).toThrow();
  queue.audioTrack=3;
  queue.ranges[0].status="added";
  expect(()=>apply("a")).toThrow();
  delete queue.ranges[0].status;
  const added=apply("a");
  expect(added.captions).toHaveLength(2);
  expect(added.overlapReview!.ranges[0].status).toBe("added");
  expect(queue.ranges[0].status).toBeUndefined();
});

it("finds a missing detected person’s reviewed solo line away from the recovery window",()=>{
  const p=sample(); p.mediaIdentity=result().sourceIdentity;
  const single=(id:string,start:number,end:number,speakerId:string):Caption=>({
    ...cue(id,id,start,end),reviewed:true,speakerId,reasons:[]});
  p.captions=[single("a",15,20,"speaker-1"),single("b",5,9,"speaker-2"),single("c",23,30,"speaker-2"),
    single("d",32,41,"speaker-3"),{...single("e",42,48,"speaker-2"),reviewed:false}];
  const speakers=["speaker-1","speaker-2"];
  const pick=(ids:string[])=>suggestVoiceReference(eligibleVoiceLines(p).references,ids,speakers,{start:2,end:6});
  expect(pick(["speaker-1"])?.id).toBe("c");
  expect(pick(speakers)).toBeUndefined();
  expect(pick(["speaker-2"])?.id).toBe("a");
  p.captions.splice(2,1);
  expect(pick(["speaker-1"])).toBeUndefined();
  expect(p.voiceReferences).toBeUndefined();
});

it("keeps a two-sided activity hint separate from confirmed voice matches",()=>{
  const p=sample(), r=result(), core=p.overlapReview!.ranges[0];
  core.edgeSpeakers=["speaker-1","speaker-2"];
  r.end=4; r.edgeStreams=[1,0];
  const hints=activityPair(parseOverlapResult(r),parseProject(serializeProject(p)).overlapReview!.ranges[0]);
  expect(hints).toEqual(["speaker-2","speaker-1"]);
  expect(candidateRows(p,r,core).every(c=>c.speakerId===null)).toBe(true);
  expect(activityPair({...r,start:1.05},core)).toBeUndefined();
  expect(activityPair(r,{...core,edgeSpeakers:undefined})).toBeUndefined();
  r.streams[0].voiceMatch={reason:"candidate",recommendedSpeakerId:"speaker-1",
    scores:[{speakerId:"speaker-1",similarity:.88},{speakerId:"speaker-2",similarity:.49}]};
  expect(activityPair(r,core)).toBeUndefined();
  expect(candidateRows(p,r,core,core.speakerIds).every(row=>row.speakerId===null)).toBe(true);
  expect(()=>parseOverlapResult({...r,edgeStreams:[1,1]})).toThrow();
  expect(()=>parseOverlapResult({...r,edgeStreams:[2,0]})).toThrow();
  core.edgeSpeakers=["speaker-1","speaker-3"];
  expect(()=>parseProject(JSON.stringify(p))).toThrow();
});

it("leaves very short overlap reactions for manual selection",()=>{
  const p=sample(),r=result();
  r.streams[1].captions=[cue("c","어",2.05,2.18)];
  const rows=candidateRows(p,r,{...p.overlapReview!.ranges[0],end:2.18});
  expect(rows.at(-1)?.issue).toBe("uncertain");
  expect(chooseFresh(rows)).toEqual({});
});

it("does not fill by timing when two streams match the same voice",()=>{
  const p=sample(), r=result(), core=p.overlapReview!.ranges[0];
  core.edgeSpeakers=["speaker-1","speaker-2"];
  r.end=4; r.edgeStreams=[1,0];
  for (const stream of r.streams) stream.voiceMatch={reason:"collision",recommendedSpeakerId:null,
    scores:[{speakerId:"speaker-1",similarity:.84},{speakerId:"speaker-2",similarity:.4}]};
  expect(activityPair(r,core)).toBeUndefined();
  expect(candidateRows(p,r,core,core.speakerIds).every(row=>row.speakerId===null)).toBe(true);
});

it("reselects fresh lines without losing an explicit speaker edit",()=>{
  const p=sample(), r=result();
  const rows=candidateRows(p,r,p.overlapReview!.ranges[0]);
  const selected=chooseFresh(rows);
  const key=Object.keys(selected)[0];
  selected[key].speakerId=p.speakers[0].id;
  expect(chooseFresh(rows,selected)[key].speakerId).toBe(p.speakers[0].id);
});

it("cannot persist a review marker at the project limit by silently dropping its queue",()=>{
  const p=sample();
  p.captions=Array.from({length:4300},(_,i)=>cue("c"+i,"가".repeat(650)));
  expect(()=>markOverlap(p,p.overlapReview!,0,"deferred")).toThrow(/용량/);
  expect(p.overlapReview!.ranges[0].status).toBeUndefined();
});

it("suppresses a line already added from the preceding overlapping window",()=>{
  const p=sample(), r=result(), q=p.overlapReview!;
  p.mediaIdentity=r.sourceIdentity;
  q.ranges=[{...q.ranges[0],start:2,end:2.6},{...q.ranges[0],start:2.8,end:3.5}];
  r.end=3.6;
  r.streams[0].captions=[];
  r.streams[1].captions=[cue("line","아까 그 문구",2.4,3.48)];
  const picks=Object.values(chooseFresh(candidateRows(p,r,q.ranges[0])));
  const next=appendOverlapCandidates(p,{...r,project:p,session:1},1,r,picks,{queue:q,index:0});
  expect(next.captions).toHaveLength(p.captions.length+1);
  const other=result();
  other.start=1.8;other.end=4.5;other.streams[0].captions=[];
  other.streams[1].captions=[cue("other","아까, 그 문구!",2.26,3.54)];
  const rows=candidateRows(next,other,q.ranges[1]);
  expect(rows[0].issue).toBe("existing");
  expect(chooseFresh(rows)).toEqual({});
});

it("only prepares unambiguous two-person windows of at least 250 ms and keeps the rest in review", () => {
  const {ranges}=sample().overlapReview!;
  const queue={audioTrack:0, ranges:[ranges[0], {start:4,end:4.21,speakerIds:ranges[0].speakerIds},
    {start:5,end:6,speakerIds:[]}, ranges[1], {start:20,end:20.25,speakerIds:ranges[0].speakerIds}]};
  expect(nextOverlap(queue,0,true)).toBe(4);
  expect(nextOverlap(queue,0,false)).toBe(1);
  expect(nextOverlap({...queue,legacy:true},0,true)).toBe(-1);
  expect(recoveryWindow(queue.ranges[1],60)).not.toBeNull();
});
