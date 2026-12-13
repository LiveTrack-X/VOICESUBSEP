import type { CutRange, Project } from "./domain";
import { buildKeepSpans, projectForEditedExport } from "./cuts";

export type SourceRange = { start:number; end:number };
export type RenderCheck = {
  keepRanges: SourceRange[]; duration:number; frameRate:number|null;
  width:number|null; height:number|null; estimatedBytes:number; freeBytes:number;
  warnings:string[]; canBurnSubtitles:boolean; availableVocalModels?:string[];
};
export type Resolution = "source" | "720p" | "1080p" | "2160p" | "vertical";

export function outputRanges(project: Project, edited: boolean): SourceRange[] {
  return buildKeepSpans(edited ? project.cuts ?? [] : [], project.duration)
    .map(span => ({start:span.sourceStart, end:Math.min(project.duration,span.sourceEnd)}));
}

/** Match the playback position on the opposite side of a source/output comparison.
 * A removed word lands at its join, which plays the next retained sample. */
export function comparePosition(time:number, ranges:readonly SourceRange[], toSource:boolean) {
  let elapsed=0;
  for(const r of ranges){
    const length=r.end-r.start;
    if(toSource){
      if(time<elapsed+length)return roundUs(r.start+Math.max(0,time-elapsed));
    }else if(time<r.end)return roundUs(elapsed+Math.max(0,time-r.start));
    elapsed=roundUs(elapsed+length);
  }
  return toSource ? ranges.at(-1)?.end??0 : elapsed;
}

const roundUs = (seconds:number) => Math.round(seconds*1e6)/1e6;

/** Select up to ten retained seconds around a join or the playhead. Move the
 * two outside edges inward to avoid slicing a spoken word during the trial. */
export function trialRanges(project:Project, ranges:SourceRange[], focus:number) {
  const length = ranges.reduce((sum,r)=>sum+r.end-r.start,0);
  if(length<=10) return ranges;
  const center = ranges.reduce((sum,r)=>sum+Math.max(0,Math.min(r.end,focus)-r.start),0);
  const from = Math.max(0, Math.min(length-10,center-5)), to = from+10;
  let elapsed = 0;
  const clips:SourceRange[] = [];
  for(const range of ranges){
    const start = Math.max(range.start,roundUs(range.start + from - elapsed));
    const end = Math.min(range.end,roundUs(range.start + to - elapsed));
    if (end>start) clips.push({start,end});
    elapsed+=range.end-range.start;
  }
  const first=clips[0], last=clips.at(-1);
  if(!first||!last)return [];
  for(const c of project.captions){
    for(const edge of c.words?.length ? c.words : [c]){
      if(edge.start<first.start && edge.end>first.start && edge.end<first.end) first.start=edge.end;
      if(edge.start<last.end && edge.end>last.end && edge.start>last.start) last.end=edge.start;
    }
  }
  return clips;
}

/** Optional caption-only reconciliation. Preserve the approved set of words
 * and bound every retained cue to its actual video span. Never change audio,
 * fabricate timings or conceal an unresolved edit on the requested clock. */
export function frameMatchedProject(source:Project, requested:SourceRange[], actual:SourceRange[], fps:number):Project|null {
  if(!Number.isFinite(fps)||fps<1||requested.length!==actual.length||!actual.length)return null;
  const wanted=renderedProject(source,requested);
  if(wanted.issues.length)return null;
  const result=renderedProject(source,actual);
  let src=0, dest=0;
  const spans=[];
  for(const [i,r] of requested.entries()){
    const a=actual[i]!;
    const tail=r.end===source.duration;
    if(Math.abs(r.start-a.start)>.5/fps+.000002 || Math.abs(r.end-a.end)>(tail?1:.5)/fps+.000002)return null;
    const to=roundUs(src+roundUs(r.end)-roundUs(r.start));
    spans.push({from:src,to,offset:dest,original:roundUs(r.start),start:roundUs(a.start),end:roundUs(a.end)});
    src=to;dest=roundUs(dest+roundUs(a.end)-roundUs(a.start));
  }
  const captions=[];
  for(const c of wanted.project.captions){
    const span=spans.find(s=>c.start>=s.from && c.end<=s.to);
    if(!span)return null;
    const map=(value:number)=>roundUs(span.offset+Math.min(span.end,Math.max(span.start,span.original+value-span.from))-span.start);
    const start=map(c.start),end=map(c.end);
    const words=c.words?.map(w=>({...w,start:map(w.start),end:map(w.end)}));
    if(end<=start || words?.some(w=>w.end<=w.start || w.start<start || w.end>end))return null;
    captions.push({...c,start,end,...(words ? {words}: {})});
  }
  return {...result.project,captions};
}

export type RenderJob = {
  id: string;
  status: "queued"|"running"|"completed"|"failed"|"cancelled";
  progress: number;
  stage: string;
  error?: string;
  result?: {url:string;filename:string;duration:number;keepRanges:SourceRange[];warnings:string[];
    requestedKeepRanges?:SourceRange[];frameRate?:number;encoder?:string;width?:number;height?:number};
};

/** Re-map sidecars using the renderer's actual frame/sample boundaries. */
export function renderedProject(source:Project, keepRanges:{start:number;end:number}[]) {
  let cursor=0;
  const cuts:CutRange[]=[];
  for(const [i,range] of keepRanges.entries()) {
    if(!Number.isFinite(range.start)||!Number.isFinite(range.end)||range.start<cursor||range.end<=range.start||range.end>source.duration+0.000001)
      throw new Error("출력에 남길 구간이 올바르지 않습니다.");
    if(range.start>cursor) cuts.push({id:`render-${i}`,start:cursor,end:range.start});
    cursor=range.end;
  }
  if(!keepRanges.length) throw new Error("출력에 남길 구간이 없습니다.");
  if(cursor<source.duration) cuts.push({id:"render-tail",start:cursor,end:source.duration});
  return projectForEditedExport({...source,schemaVersion:2,cuts});
}
