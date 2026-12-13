import type { MediaInfo } from "./api";
import { mixRequest } from "./audioMixer";
import type { Project } from "./domain";
import { assertProjectMedia } from "./mediaIdentity";
import { frameMatchedProject, outputRanges, renderedProject, trialRanges, type RenderCheck, type Resolution, type SourceRange } from "./render";
import { exportAss, type AssEffect } from "./subtitle-export";

export type RenderSettings = {
  format:"mp4"|"mp3"|"m4a"|"wav";
  track:number|"mix";
  frameRate:"original"|"30"|"60";
  resolution:Resolution;
  encoder:"cpu"|"auto";
  normalizeAudio:boolean;
  vocalModel:string|null;
  cutFadeMs:number;
  edited:boolean;
  trial:boolean;
  focus:number;
};
export const initialSettings:RenderSettings = {
  format:"mp4",track:0,frameRate:"original",resolution:"source",encoder:"cpu",normalizeAudio:false,
  vocalModel:null,cutFadeMs:0,edited:true,trial:false,focus:0,
};

export function renderRequest(project:Project,media:MediaInfo,settings:RenderSettings) {
  assertProjectMedia(project,media);
  if(Math.abs(media.duration-project.duration)>.15)throw new Error("원본 길이가 프로젝트와 다릅니다. 같은 원본 파일을 연결하세요.");
  const video=settings.format==="mp4";
  const full=outputRanges(project,settings.edited);
  const keepRanges=(settings.trial?trialRanges(project,full,settings.focus):full)
    .map(r=>({...r,end:Math.min(r.end,media.duration)}));
  const options={
    format:settings.format,frameRate:video?settings.frameRate:"30" as const,
    encoder:video?settings.encoder:"cpu",resolution:video?settings.resolution:"source",
    cutFadeMs:keepRanges.length>1 ? settings.cutFadeMs : 0,normalizeAudio:settings.normalizeAudio,
  };
  if(settings.track==="mix"){
    const plan=project.audioMix;
    if(!plan?.tracks.length)throw new Error("오디오 믹서에서 트랙을 먼저 저장하세요.");
    const tracks=plan.tracks.map(t=>t.sha256===media.sha256 ? {...t,mediaId:media.id} : t);
    // A muted original can supply the picture while a music-only mix supplies audio.
    if(video && !tracks.some(t=>t.mediaId===media.id)){
      if(tracks.length>=16 || !media.sha256 || !media.audioTracks.length)
        throw new Error("오디오 믹서에 원본 영상을 추가하세요.");
      tracks.push({id:crypto.randomUUID(),name:"Video",audioTrack:media.audioTracks[0]!.index,mediaId:media.id,
        sha256:media.sha256,muted:true,gainDb:0,offsetSeconds:0});
    }
    const body=mixRequest({...plan,tracks,videoMediaId:video?media.id:null,applyCuts:true,
      format:settings.format,frameRate:options.frameRate},media.duration,keepRanges);
    return {url:"/api/audio-mixes",keepRanges,body:{...body,...options}};
  }
  return {url:"/api/renders",keepRanges,body:{
    ...options,mediaId:media.id,projectId:project.id,projectName:project.name.slice(0,200),
    audioTrack:settings.track,vocalModel:settings.vocalModel,keepRanges
  }};
}

export function prepareSidecars(project:Project, requested:SourceRange[]|undefined, actual:SourceRange[], fps?:number|null) {
  const derived=renderedProject(project,actual);
  const matched=derived.issues.length && requested && fps ? frameMatchedProject(project,requested,actual,fps) : null;
  return {...derived,matched};
}

export function burnText(project:Project,check:RenderCheck,effect:AssEffect){
  if(!check.canBurnSubtitles)throw new Error("FFmpeg 자막 필터가 필요합니다.");
  if(!project.captions.length)throw new Error("이 구간에는 표시할 자막이 없습니다.");
  return exportAss(project,false,{edited:true,effect,width:check.width,height:check.height});
}
