import type { Caption, ReviewReason } from "./domain";
import { reviewReasonLabels } from "./reviewReasons";
export const reviewTabs = { all: "전체 자막", pending: "검수 필요", unassigned: "미배정", deferred: "보류" } as const;
export type ReviewTab = keyof typeof reviewTabs;
export type ReviewRange = {kind:"time"; start:number} | {kind:"batch"; ids:string[]} | null;
export type ReviewView = {
  tab:ReviewTab; speaker:string; reason:ReviewReason | ""; range:ReviewRange;
  detail:boolean; follow:boolean; offset?:number;
};
export type ReviewCommand = "finishReview" | "deferReview" | "listenReview";
// In-memory only. Queries must never enter local storage or a project file.
export type ReviewReturn = { id: string|null; view: ReviewView; query: string };
export type ReviewControls = {
  capture:()=>ReviewReturn;
  adjacent:(direction:-1|1)=>string|null;
  command:(action: ReviewCommand)=>boolean;
  resume:(id:string, view?:ReviewView)=>void;
  start:()=>void;
};
export function readView(value:unknown):ReviewView|undefined {
  if (!value || typeof value !== "object") return;
  const v=value as ReviewView;
  if (typeof v.tab!=="string" || !Object.hasOwn(reviewTabs, v.tab) || typeof v.speaker!=="string" || typeof v.reason!=="string" ||
    (v.reason && !Object.hasOwn(reviewReasonLabels,v.reason)) || typeof v.follow!=="boolean" || typeof v.detail!=="boolean") return;
  const r=v.range;
  if (r!==null && !(r?.kind==="time" && Number.isFinite(r.start) && r.start>=0) &&
    !(r?.kind==="batch" && Array.isArray(r.ids) && r.ids.length>0 && r.ids.length<=20 && r.ids.every(id=>typeof id==="string"))) return;
  return {tab:v.tab, speaker:v.speaker, reason:v.reason, detail:v.detail, follow:v.follow, range:r,
    offset:Number.isFinite(v.offset) ? v.offset : undefined};
}
export function matchesTab(c:Caption, tab:ReviewTab) {
  switch(tab){
    case "all": return true;
    case "pending": return !c.reviewed && !c.deferred && c.reasons.length>0;
    case "deferred": return !!c.deferred;
    case "unassigned": return c.speakerId===null;
  }
}
export function inReviewScope(c:Caption, view: Pick<ReviewView,"range"|"speaker"|"reason">) {
  const {range,speaker,reason}=view;
  return (!range || (range.kind==="time" ? c.start>=range.start && c.start<range.start+600 : range.ids.includes(c.id))) &&
    (speaker==="all" || (c.speakerId??"none")===speaker) && (!reason || c.reasons.includes(reason));
}
export function reviewCounts(rows:readonly Caption[]) {
  const counts={all:rows.length,pending:0,deferred:0,unassigned:0};
  for (const c of rows) {
    if (matchesTab(c,"pending")) counts.pending++;
    if (c.deferred) counts.deferred++;
    if (c.speakerId===null) counts.unassigned++;
  }
  return counts;
}
export function nextInReview(rows:readonly Caption[], current:string|null, tab:ReviewTab) {
  const position=rows.findIndex(c=>c.id===current);
  // Do not wrap at the end. Earlier rows need an explicit return.
  for(let i=position+1;i<rows.length;i++){
    const c=rows[i]!;
    if(matchesTab(c,tab) && (tab==="deferred" || !c.deferred) && !c.reviewed)return c;
  }
}

// Preserve the project ordering even when several speakers start at the
// same instant or the last reviewed line has left the pending filter.
export function reviewBatch(sorted:readonly Caption[], matching:readonly Caption[], tab:ReviewTab,
  anchor:{from:string|null}|{after:string}):Caption[] {
  const id="after" in anchor ? anchor.after : anchor.from;
  const index=id===null ? -1 : sorted.findIndex(row=>row.id===id);
  if(index<0 && "after" in anchor)return [];
  const eligible=new Set(matching.map(row=>row.id));
  const result:Caption[]=[];
  for(let i=Math.max(0,index+("after" in anchor?1:0));i<sorted.length && result.length<20;i++){
    const row=sorted[i]!;
    if(eligible.has(row.id) && matchesTab(row,tab))result.push(row);
  }
  return result;
}
