import { expect, it } from "vitest";
import { createProject, exportSrt, parseProject, type Caption } from "./domain";
import { bulkEditCaptions, editCaption, mergeCaptions, splitCaptionParts } from "./editorOperations";
import { rememberPosition, resumeView } from "./reviewPosition";
import { inReviewScope, matchesTab, nextInReview, reviewBatch, readView, reviewCounts, type ReviewView } from "./reviewWorkflow";
import { defaultShortcuts, restoreShortcutBindings, shortcutActionForEvent } from "./shortcuts";

const rows:Caption[] = Array.from({length: 7200}, (_, i) => ({
  id: "c"+i, text: "검수 문구 "+i, start: i*2, end: i*2+1.5,
  speakerId: null, reviewed:false, reasons:["unassigned","timing"],
}));
const view: ReviewView = {tab:"pending", speaker:"none", reason:"timing", detail:true,
  follow:false, range:{kind:"batch",ids:rows.slice(5,25).map(c=>c.id)}, offset:47};
const project = {...createProject(),duration:14400,captions:rows.slice(0,3)};

it("counts each line once, skips deferred rows without wrapping and never auto-assigns",()=>{
  const sequence = [rows[0],editCaption(rows[1],{deferred:true}),editCaption(rows[2],{reviewed:true}),rows[3]];
  expect(reviewCounts(sequence)).toEqual({all:4,unassigned:4,pending:2,deferred:1});
  expect(nextInReview(sequence,"c0","pending")).toBe(rows[3]);
  expect(nextInReview(sequence,"c3","pending")).toBeUndefined();
  expect(nextInReview(sequence,null,"deferred")).toBe(sequence[1]);
  expect(matchesTab({...rows[0],reasons:[]},"pending")).toBe(false);
  expect(sequence.every(c=>c.speakerId===null)).toBe(true);
});

it.each([1,2])("round trips deferred state in project v%i without changing SRT",schemaVersion=>{
  const original={...project,schemaVersion,...(schemaVersion===2?{cuts:[]}:{})};
  const edited={...original,captions:[{...rows[0],deferred:true},...original.captions.slice(1)]};
  const restored=parseProject(JSON.stringify(edited));
  expect(restored.captions[0].deferred).toBe(true);
  expect(exportSrt(restored)).toBe(exportSrt(project));
  expect(parseProject(JSON.stringify(original)).captions[0].deferred).toBeUndefined();
  expect(()=>parseProject(JSON.stringify({...original,captions:[{...rows[0],reviewed:true,deferred:true}]}))).toThrow();
});

it("removes deferral on completion and on structural edits",()=>{
  const held=editCaption(rows[0],{deferred:true});
  const p={...project,captions:[held,rows[1]]};
  expect(editCaption(held,{reviewed:true}).deferred).toBeUndefined();
  expect(bulkEditCaptions(p,new Set([held.id]),{kind:"review",reviewed:true}).captions[0].deferred).toBeUndefined();
  expect(splitCaptionParts(held,"검수","문구",1,"right").every(c=>!c.deferred&&!c.reviewed)).toBe(true);
  expect(mergeCaptions(p,held.id,rows[1].id).captions[0].deferred).toBeUndefined();
});

it("keeps the batch fixed and puts time boundary crossings in only one range",()=>{
  const batch=rows.filter(c=>inReviewScope(c,view));
  expect(batch).toHaveLength(20);
  expect(batch[0]).toBe(rows[5]);
  expect(rows.slice(6).filter(c=>inReviewScope(c,view))).toHaveLength(19);
  const time={...view,range:{kind:"time" as const,start:600}};
  expect(rows.filter(c=>inReviewScope(c,time))).toHaveLength(300);
  expect(inReviewScope({...rows[299],end:601},time)).toBe(false);
  expect(inReviewScope(rows[600],time)).toBe(false);
  expect(inReviewScope({...rows[300],reasons:[]},time)).toBe(false);
});

it("keeps view settings on this device without retaining search text or malformed batches",()=>{
  let raw="";
  const store={getItem:()=>raw,setItem:(_:string,v:string)=>{raw=v;}};
  const state={...view,search:"private query"};
  rememberPosition({...project,captions:rows},"c5",store,state);
  expect(resumeView(project,store)).toEqual(view);
  expect(raw).not.toMatch(/private query|검수 문구/);
  expect(readView({...view,tab:"__proto__"})).toBeUndefined();
  expect(readView({...view,range:{kind:"batch",ids:Array(21).fill("id")}})).toBeUndefined();
});

it("respects older bindings and protects IME composition in the caption field",()=>{
  const {finishReview, deferReview, listenReview, ...previous}=defaultShortcuts();
  const upgraded=restoreShortcutBindings({...previous,play:finishReview});
  expect(upgraded.play).toBe(finishReview);
  expect(upgraded.finishReview).toBeNull();
  expect([upgraded.deferReview,upgraded.listenReview]).toEqual([deferReview,listenReview]);
  const target={closest:(s:string)=>s.includes("textarea")} as unknown as EventTarget;
  const event={target,code:"Enter",altKey:true,ctrlKey:false,metaKey:false,shiftKey:false,repeat:false,isComposing:false,defaultPrevented:false};
  expect(shortcutActionForEvent(event,defaultShortcuts())).toBe("finishReview");
  expect(shortcutActionForEvent({...event,isComposing:true},defaultShortcuts())).toBeNull();
  expect(shortcutActionForEvent({...event,keyCode:229},defaultShortcuts())).toBeNull();
  expect(shortcutActionForEvent({...event,altKey:false,ctrlKey:true},defaultShortcuts(),false,false)).toBe("splitCursor");
});

it("continues after the exact batch boundary with simultaneous speakers",()=>{
  const parallel=rows.slice(0,42).map(c=>({...c,start:5,end:7}));
  const batch=reviewBatch(parallel,parallel,"pending",{from:"c1"});
  expect(batch.map(c=>c.id)).toEqual(rows.slice(1,21).map(c=>c.id));
  const remaining=parallel.filter(c=>!batch.includes(c));
  expect(reviewBatch(parallel,remaining,"pending",{after:"c20"})[0]?.id).toBe("c21");
  expect(reviewBatch(parallel,remaining,"pending",{after:"gone"})).toEqual([]);
});
