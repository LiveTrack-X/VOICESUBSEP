import { expect, it } from "vitest";
import { createProject, type Project } from "./domain";
import { POSITION_KEY, rememberPosition, resumeCaption } from "./reviewPosition";

function memory() {
  const records = new Map<string,string>();
  return { getItem: (k: string) => records.get(k) ?? null, setItem: (k: string,v: string) => { records.set(k,v); } };
}
const project: Project = { ...createProject(), id:"test", captions: Array.from({length:1178},(_,i) =>
  ({id: "cue-"+i, start: 2*i, end: 2*i+1, text: "Private dialogue", reviewed: false, speakerId:null, reasons:[]})) };

it("resumes by ID after reordering and never stores dialogue or a file path", () => {
  const store = memory();
  expect(rememberPosition(project,"cue-1176",store)).toBe(true);
  expect(store.getItem(POSITION_KEY)).not.toContain("Private");
  expect(resumeCaption({...project,captions:project.captions.slice().reverse()},store)).toBe(project.captions[1176]);
  expect(resumeCaption({...project,id:"other"},store)).toBeUndefined();
  expect(resumeCaption({...project,captions:project.captions.slice(0,2)},store)).toBeUndefined();
  expect(resumeCaption({...project,mediaIdentity:{sha256:"a".repeat(64),bytes:42}},store)).toBeUndefined();
});
it("keeps a bounded list and tolerates damaged or blocked storage", () => {
  const store = memory();
  store.setItem(POSITION_KEY,"not-json");
  expect(resumeCaption(project,store)).toBeUndefined();
  for(let i=0;i<30;i++) rememberPosition({...project,id:String(i)},"cue-2",store);
  expect(JSON.parse(store.getItem(POSITION_KEY)!)).toHaveLength(25);
  expect(resumeCaption({...project,id:"0"},store)).toBeUndefined();
  const blocked = {getItem:()=>{throw new Error()},setItem:()=>{throw new Error()}};
  expect(rememberPosition(project,"cue-2",blocked)).toBe(false);
  expect(resumeCaption(project,blocked)).toBeUndefined();
});
