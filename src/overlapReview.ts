import { MAX_PROJECT_BYTES, type Caption, type Project } from "./domain";
import type { OverlapResult, OverlapSelection } from "./speechTools";

export type ReviewStatus = "added" | "checked" | "deferred";
export type OverlapRange = { start:number; end:number; speakerIds:string[]; edgeSpeakers?:[string,string]; status?: ReviewStatus };
export type OverlapQueue = { audioTrack:number | null; legacy?:true; ranges:OverlapRange[] };
type Span = Pick<OverlapRange,"start"|"end">;
const overlaps = (a:Span,b:Span) => Math.min(a.end,b.end) - Math.max(a.start,b.start);
const LIMIT = 5000;

export function parseOverlapQueue(value:unknown, duration:number, speakers:Set<string>):OverlapQueue {
  const bad = ():never => { throw new Error("겹침 검수 목록 형식이 올바르지 않습니다."); };
  const fields = (input:unknown, keys:string[]) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k=>!keys.includes(k))) return bad();
    return input as Record<string,unknown>;
  };
  const raw=fields(value, ["audioTrack","legacy","ranges"]);
  const { audioTrack, legacy }=raw;
  if (legacy !== undefined && legacy !== true) return bad();
  if (audioTrack === null && !legacy) return bad();
  if (audioTrack !== null && (typeof audioTrack !== "number" || !Number.isInteger(audioTrack) || audioTrack<0 || audioTrack>4096)) return bad();
  if (!Array.isArray(raw.ranges) || !raw.ranges.length || raw.ranges.length>LIMIT) return bad();
  let last=0;
  const ranges:OverlapRange[]=raw.ranges.map(item=>{
    const {start,end,speakerIds,status,edgeSpeakers}=fields(item,["start","end","speakerIds","status","edgeSpeakers"]);
    if (typeof start !== "number" || !Number.isFinite(start) || start<last || typeof end !== "number"
      || !Number.isFinite(end) || end<=start || end>duration || (!legacy && end-start>18.000001)
      || !Array.isArray(speakerIds) || (!legacy && speakerIds.length<2) || speakerIds.length>speakers.size
      || new Set(speakerIds).size!==speakerIds.length || speakerIds.some(id=>typeof id!=="string" || !speakers.has(id))
      || (status!==undefined && status!=="deferred" && status!=="checked" && status!=="added")) return bad();
    const range:OverlapRange={start,end,speakerIds:[...speakerIds],...(status ? {status} : {})};
    if (edgeSpeakers!==undefined) {
      if (legacy || speakerIds.length!==2 || end-start<.5 || !Array.isArray(edgeSpeakers)
        || edgeSpeakers.length!==2 || edgeSpeakers[0]===edgeSpeakers[1]
        || !edgeSpeakers.every(id=>speakerIds.includes(id))) return bad();
      range.edgeSpeakers=[edgeSpeakers[0],edgeSpeakers[1]];
    }
    last=end;
    return range;
  });
  return {audioTrack,ranges,...(legacy ? {legacy:true} : {})};
}

/** Old projects lack exact model windows and the source track. Keep this
 * approximation explicit and only persist it after a review action. */
export function overlapQueue(project:Project): OverlapQueue | null {
  if (project.overlapReview) return project.overlapReview;
  const ranges:OverlapRange[]=[];
  const cues=project.captions.filter(c=>!c.reviewed && c.reasons.includes("overlap") && !c.reasons.includes("edited")
    && c.start<project.duration && c.end>c.start).sort((a,b)=>a.start-b.start);
  for (const cue of cues) {
    const ids=cue.speakerEvidence?.activity.map(a=>a.speakerId).filter(id=>project.speakers.some(s=>s.id===id)) ?? [];
    const prev=ranges.at(-1), end=Math.min(cue.end,project.duration);
    if (prev && cue.start<prev.end) {
      prev.end=Math.max(prev.end,end);
      prev.speakerIds=[...new Set([...prev.speakerIds,...ids])];
    } else if (ranges.length<LIMIT) ranges.push({start:cue.start,end,speakerIds:[...new Set(ids)]});
    else break;
  }
  return ranges.length ? {audioTrack:null,legacy:true,ranges} : null;
}

/** A browser and a container can disagree by a fraction of a frame at EOF.
 * Never move a caption or keep a detection outside the newly verified media. */
export function withSourceDuration(project:Project, duration:number):Project {
  const queue=project.overlapReview;
  if (!queue || queue.ranges.at(-1)!.end<=duration) return {...project,duration};
  const ranges=queue.ranges.filter(r=>r.start<duration).map(r=>r.end<=duration ? r : {...r,end:duration,edgeSpeakers:undefined});
  return {...project,duration,overlapReview:ranges.length ? {...queue,ranges} : undefined};
}

export function firstOverlap(queue:OverlapQueue) {
  const pending=queue.ranges.findIndex(r=>!r.status);
  return pending>=0 ? pending : Math.max(0,queue.ranges.findIndex(r=>r.status==="deferred"));
}

export type OverlapReviewStep = {queue:OverlapQueue; index:number};

export function coversOverlap(cue:Caption, core:OverlapRange) {
  return overlaps(cue,core)>0 && (!cue.words?.length || cue.words.some(w=>overlaps(w,core)>0));
}

export function markOverlap(project:Project, queue:OverlapQueue, index:number, status:ReviewStatus | undefined):Project {
  const prior=queue.ranges[index]?.status;
  if (!queue.ranges[index] || (status && (prior==="added" || prior==="checked"))
    || (project.overlapReview && project.overlapReview!==queue)) {
    throw new Error("검토 중 프로젝트·원본·트랙이 변경되었습니다. 다시 실행하세요.");
  }
  const ranges=queue.ranges.slice();
  const {status:_previous, ...span}=ranges[index];
  ranges[index]=status ? {...span,status} : span;
  const next={...project,overlapReview:{...queue,ranges}};
  if (new TextEncoder().encode(JSON.stringify(next)).byteLength>MAX_PROJECT_BYTES) {
    throw new Error("프로젝트 용량을 초과해 겹침 검수 변경을 저장할 수 없습니다.");
  }
  return next;
}

export function nextOverlap(queue:OverlapQueue, current:number, automatic:boolean) {
  if (automatic && queue.legacy) return -1;
  for (let step=1;step<=queue.ranges.length;step++) {
    const i=(current+step)%queue.ranges.length, row=queue.ranges[i];
    if (i===current || row.status) continue;
    const length=row.end-row.start;
    if (!automatic || (row.speakerIds.length===2 && length>=.25 && length<=20+1e-9)) return i;
  }
  return -1;
}

export function recoveryWindow(span:OverlapRange, duration:number):Span | null {
  if (span.speakerIds.length>2 || duration<2 || span.end-span.start>20+1e-9 || span.end>duration) return null;
  const padding=Math.min(1,(20-(span.end-span.start))/2);
  const start=Math.min(duration-2,Math.max(0,span.start-padding));
  return {start,end:Math.min(duration,start+20,Math.max(start+2,span.end+padding))};
}

export function voiceProposal(result:OverlapResult, index:number, enrolled:string[], active?:string[]) {
  const match=result.streams.find(s=>s.index===index)?.voiceMatch;
  const id=match?.recommendedSpeakerId;
  if (!match || !id || match.reason!=="candidate" || (active?.length && !active.includes(id))
    || result.streams.some(s=>s.index!==index && s.voiceMatch?.recommendedSpeakerId===id)) return null;
  const speakers=new Set(enrolled);
  const scores=match.scores.slice().sort((a,b)=>b.similarity-a.similarity);
  if (scores.length<2 || speakers.size!==scores.length || !scores.every(s=>speakers.has(s.speakerId))
    || scores[0].speakerId!==id || scores[0].similarity<.75 || scores[0].similarity-scores[1].similarity<.15) return null;
  return id;
}

const normalize = (text:string)=>text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
function similar(a:string,b:string) {
  if (Math.min(a.length,b.length)<4) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const max=Math.max(a.length,b.length);
  if (max>128 || Math.abs(a.length-b.length)>max*.2) return false;
  let row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const next=[i];
    for(let j=1;j<=b.length;j++) next.push(Math.min(next[j-1]+1,row[j]+1,row[j-1]+Number(a[i-1]!==b[j-1])));
    row=next;
  }
  return row[b.length]<=max*.2;
}

export type CandidateIssue = "existing" | "similar" | "pair" | "context" | "uncertain";
export type CandidateRow = {key:string; caption:Caption; streamIndex:number; speakerId:string|null; issue:CandidateIssue|null};
function coincides(a:Span,b:Span) {
  return overlaps(a,b)>=Math.min(a.end-a.start,b.end-b.start)*.35;
}

function pairedEdges(result:OverlapResult,core?:OverlapRange):[string,string]|undefined {
  const names=core?.edgeSpeakers, order=result.edgeStreams;
  if (!core || !names || !order || core.end-core.start<.5 ||
      Math.abs(core.start-result.start-1)>.000126 || Math.abs(result.end-core.end-1)>.000126) return;
  return [names[order[0]],names[order[1]]];
}

function contradictory(result:OverlapResult,pair:[string,string]) {
  return result.streams.some(s=>s.voiceMatch?.reason==="collision" ||
    (s.voiceMatch?.recommendedSpeakerId && s.voiceMatch.recommendedSpeakerId!==pair[s.index]));
}

/** Context can support a manual two-person shortcut, never a voice match.
 * Both sides must be unambiguous and consistent with any voice evidence. */
export function activityPair(result:OverlapResult,core?:OverlapRange) {
  const pair=pairedEdges(result,core);
  return pair && !contradictory(result,pair) ? pair : undefined;
}

export function candidateRows(project:Project, result:OverlapResult, core?:OverlapRange, enrolled:string[]=[]):CandidateRow[] {
  const local=project.captions.filter(c=>overlaps(c,result)>0).sort((a,b)=>a.start-b.start);
  const edges=pairedEdges(result,core);
  const conflict=edges && contradictory(result,edges);
  const rows=result.streams.flatMap(stream=>{
    const speakerId=conflict ? null : voiceProposal(result,stream.index,enrolled,core?.speakerIds);
    return stream.captions.map(caption=>({key:stream.index+":"+caption.id,caption,streamIndex:stream.index,
      speakerId, text:normalize(caption.text)}));
  });
  return rows.map(({text,...row},i)=>{
    const cue=row.caption;
    const nearby=local.filter(c=>coincides(c,cue)).map(c=>normalize(c.text)).filter(Boolean);
    let issue:CandidateIssue|null=null;
    if (core && !coversOverlap(cue,core)) issue="context";
    else if (!text) issue="uncertain";
    else if (nearby.includes(text) || nearby.join("")===text) issue="existing";
    else if (nearby.some(t=>similar(t,text)) || similar(nearby.join(""),text)) issue="similar";
    else if (rows.some((other,j)=>j!==i && coincides(cue,other.caption) && (other.text===text || similar(other.text,text)))) issue="pair";
    else if ((core && core.end-core.start<.25) || cue.reasons.includes("speech_uncertain") || cue.reasons.includes("timing")) issue="uncertain";
    return {...row,issue};
  });
}

export function chooseFresh(rows:CandidateRow[], previous:Record<string,OverlapSelection>={}):Record<string,OverlapSelection> {
  const choices:Record<string,OverlapSelection>={};
  for (const {key,issue,caption,streamIndex,speakerId} of rows) if (!issue)
    choices[key]=previous[key] ?? {streamIndex,captionId:caption.id,speakerId};
  return choices;
}
