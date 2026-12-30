import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Magnet, LocateFixed, ScanLine, AudioLines, ZoomIn, ZoomOut } from "lucide-react";
import { formatTime, type Project } from "../domain";
import type { MediaSource } from "../mediaSource";
import { uploadMedia, type MediaInfo } from "../api";
import { CaptionTimelineLane } from "./CaptionTimelineLane";
import { resizeCaption } from "../timelineEditing";
import { NoteTimelineLane } from "./NoteTimelineLane";
import { normalizeCuts } from "../cuts";
import { useI18n } from "../i18n";
import { editableSpeakers } from "../speakerOperations";
import { renameTimelineSpeaker } from "../timelineSpeakerName";
import { deleteTimelineTarget, moveTimelineTarget, timelineMovePlan, timelineTarget, type TimelineMenuAnchor, type TimelineTarget } from "../timelineContext";
import { TimelineContextMenu } from "./TimelineContextMenu";
import { TimelineGaps } from "./TimelineGaps";
import "./timeline-layout.css";
import { orderedCaptions, type CaptionEditAction } from "../captionRestructure";
import { CaptionEditActions } from "./CaptionEditActions";
import { TIMELINE_SECONDS, TIMELINE_ZOOM_LEVELS } from "../timelineZoom";
import { useTimelineNavigation } from "./useTimelineNavigation";
import { TimelinePlayhead } from "./TimelinePlayhead";
import { TimelineRuler } from "./TimelineRuler";
import { TimelineWaveform, type Wave } from "./TimelineWaveform";

const LAYOUT_STORAGE_KEY = "voicesubsep-timeline-layout-v1";
const DEFAULT_HEIGHT = 180;
const MIN_HEIGHT = 100;
const MAX_HEIGHT = 480;
type TimelineLayout = { height: number; collapsed: boolean };

function readLayout(): TimelineLayout {
  const defaults = { height: DEFAULT_HEIGHT, collapsed: false };
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw || raw.length > 256) return defaults;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object") return defaults;
    const value = saved as Record<string, unknown>;
    if (value.version !== 1 || typeof value.collapsed !== "boolean" || typeof value.height !== "number" || !Number.isFinite(value.height)) return defaults;
    return { height: Math.round(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, value.height))), collapsed: value.collapsed };
  } catch {
    return defaults;
  }
}

function saveLayout(layout: TimelineLayout) {
  try { localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ version: 1, ...layout })); }
  catch { /* The current layout remains usable when local storage is unavailable. */ }
}

export function Timeline({
  project,
  playing = false,
  videoRef,
  file,
  update,
  onError,
  time,
  preview,
  previewWord,
  previewRange,
  stopRange,
  selected,
  previewNote,
  selectedNote,
  seek,
  editCaption,
  editNote,
  restructureCaption,
}: {
  project: Project;
  playing?: boolean;
  videoRef?: RefObject<HTMLVideoElement | null>;
  file: MediaSource | null;
  update: (change: (project: Project) => Project) => void;
  onError: (message: string) => void;
  time: number;
  preview: (time: number, captionId?: string, speakerId?: string) => void;
  previewWord?: (time: number, id: string) => void;
  previewRange?: (start: number, end: number) => void;
  stopRange?: () => void;
  selected: string | null;
  previewNote: (id: string) => void;
  selectedNote: string | null;
  seek: (time: number) => void;
  editCaption: (id: string) => void;
  editNote: (id: string) => void;
  restructureCaption?: (id: string, action: CaptionEditAction) => void;
}) {
  const {t}=useI18n();
  const [snap, setSnap] = useState(false);
  const [gapReview, setGapReview] = useState<Project | null>(null);
  const hasWords = useMemo(() => project.captions.some(c => c.words?.length), [project.captions]);
  const [contextMenu, setContextMenu] = useState<{ projectId: string; target: TimelineTarget; anchor: TimelineMenuAnchor } | null>(null);
  const menuItem = contextMenu?.projectId === project.id ? timelineTarget(project,contextMenu.target) : undefined;
  const movePlan = contextMenu && menuItem ? timelineMovePlan(project,contextMenu.target,time) : null;
  const ordered = useMemo(() => orderedCaptions(project.captions), [project.captions]);
  const contextCaptionIndex = contextMenu?.target.kind === "caption" ? ordered.findIndex(item => item.id === contextMenu.target.id) : -1;
  const [layout, setLayout] = useState(readLayout);
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 1000px)").matches);
  const [focusExpanded, setFocusExpanded] = useState(false);
  // A narrow window starts compact without replacing the saved desktop layout.
  const compactFocus = narrow;
  const collapsed = compactFocus ? !focusExpanded : layout.collapsed;
  useEffect(() => { if (contextMenu && (!menuItem || collapsed)) setContextMenu(null); }, [contextMenu,menuItem,collapsed]);
  function openContext(target: TimelineTarget, anchor: TimelineMenuAnchor) { setContextMenu({ projectId: project.id, target, anchor }); }
  function contextAction(action: "edit" | "seek" | "move" | "delete") {
    if (!contextMenu || !menuItem || contextMenu.projectId !== project.id) { setContextMenu(null); return; }
    const { projectId, target } = contextMenu;
    setContextMenu(null);
    if (action === "edit") { if (target.kind === "note") editNote(target.id); else editCaption(target.id); }
    else if (action === "seek") seek(menuItem.start);
    else update(current => current.id !== projectId ? current : action === "move" ? moveTimelineTarget(current,target,time) : deleteTimelineTarget(current,target));
  }
  useEffect(() => {
    const query = window.matchMedia("(max-width: 1000px)");
    const changed = () => setNarrow(query.matches);
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  useEffect(() => { if (!compactFocus) setFocusExpanded(false); }, [compactFocus]);
  const [maxHeight, setMaxHeight] = useState(MAX_HEIGHT);
  const [resizing, setResizing] = useState(false);
  const [waveform,setWaveform] = useState(false);
  const [media,setMedia] = useState<MediaInfo|null>(null);
  const [audioTrack,setAudioTrack] = useState(0);
  const [waveBusy,setWaveBusy] = useState(false);
  // Always revalidate on show. Only reuse decoded peaks for the same source.
  const waveCache=useMemo(()=>new Map<string,Wave>(),[file,media?.id,media?.sha256,media?.bytes,media?.duration,audioTrack]);
  const captionGroups=useMemo(()=>{
    const groups=new Map<string,Project["captions"]>();
    for(const caption of project.captions){const key=caption.speakerId??"";const rows=groups.get(key)??[];rows.push(caption);groups.set(key,rows);}
    return groups;
  },[project.captions]);
  const waveGeneration=useRef(0);
  useEffect(()=>{waveGeneration.current++;setWaveform(false);setMedia(null);setAudioTrack(0);setWaveBusy(false);return()=>{waveGeneration.current++;};},[file]);
  async function loadWaveform() {
    if(!file)return;
    const generation=++waveGeneration.current;setWaveBusy(true);
    try {
      const info=await uploadMedia(file);
      if(generation!==waveGeneration.current)return;
      setMedia(info);
      const track=info.audioTracks.some(track=>track.index===audioTrack)?audioTrack:info.audioTracks[0]?.index;
      if(track===undefined)throw new Error(t("분석할 오디오 트랙이 없습니다."));
      setAudioTrack(track);
      setWaveform(true);
    }catch(error){if(generation===waveGeneration.current)onError((error as Error).message);}
    finally{if(generation===waveGeneration.current)setWaveBusy(false);}
  }
  function changeBoundary(id:string,edge:"start"|"end",position:number) {
    update(p=>{
      const current=p.captions.find(c=>c.id===id);if(!current)return p;
      // The lane already applied drag snapping or the keyboard step.
      const next=resizeCaption(current,edge,position,p.duration,true);if(next===current)return p;
      return {...p,captions:p.captions.map(c=>c.id===id?next:c)};
    });
  }
  function renameSpeaker(id: string, originalName: string, name: string) {
    update(project => renameTimelineSpeaker(project, id, originalName, name));
  }
  const sectionRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; height: number } | null>(null);
  const latestLayout = useRef(layout);
  latestLayout.current = layout;
  const contentId = useId();
  const height = Math.min(layout.height, maxHeight);
  const clampHeight = (value: number) => Math.round(Math.max(MIN_HEIGHT, Math.min(maxHeight, value)));
  const commitLayout = (next: TimelineLayout) => {
    latestLayout.current = next;
    setLayout(next);
    saveLayout(next);
  };

  useLayoutEffect(() => {
    const workspace = sectionRef.current?.parentElement;
    if (!workspace) return;
    const measure = () => {
      const available = workspace.clientHeight;
      // At 720p, allow a waveform and at least one full word lane together.
      const reserve = window.innerWidth >= 1200 ? (waveform ? 420 : 460) : 240;
      if (available > 0) setMaxHeight(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.floor(available * 0.45), available - reserve)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [waveform]);

  useEffect(() => {
    const timeout = window.setTimeout(() => saveLayout(layout), 150);
    return () => window.clearTimeout(timeout);
  }, [layout]);
  useEffect(() => () => saveLayout(latestLayout.current), []);
  const duration = useMemo(() => Math.max(
    project.duration, ...project.captions.map(c => c.end), ...project.notes.map(n => n.end ?? n.start),
  ) || 30, [project.duration, project.captions, project.notes]);
  const {scrollRef, rulerRef, rangeRef, zoom, seconds, width, limit, follow, setFollow, changeZoom, center} =
    useTimelineNavigation(project.id, duration, time, collapsed, playing);
  const chosen = useMemo(() => selected ? project.captions.find(c => c.id === selected) : null, [selected, project.captions]);
  const cuts = useMemo(() => normalizeCuts(project.cuts ?? [], project.duration), [project.cuts, project.duration]);
  const zoomValue = seconds ? "s" + seconds : String(zoom);
  const help = t("Ctrl+휠로 확대 · Shift+휠로 이동 · 클릭하여 원본 재생");
  const moveOverview = (element: HTMLDivElement, x: number) => {
    const box = element.getBoundingClientRect();
    setFollow(false);
    center(Math.min(1, Math.max(0, (x - box.left) / box.width)) * duration);
  };
  const speakers = useMemo(() => editableSpeakers(project), [project.captions, project.speakers, project.speakerCount]);
  const lanes = [
    ...speakers,
    ...(captionGroups.has("")
      ? [{ id: "", name: t("미배정"), color: "#8892a3" }]
      : []),
  ];
  return (
    <section
      ref={sectionRef}
      className={`timeline timeline-adjustable${collapsed ? " timeline-collapsed" : ""}${resizing ? " timeline-resizing" : ""}`}
      style={{ height: collapsed ? 42 : height }}
      aria-label={t("인물별 타임라인")}
    >
      {!collapsed && <div
        className="timeline-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label={t("타임라인 높이 조절")}
        aria-orientation="horizontal"
        aria-controls={contentId}
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={maxHeight}
        aria-valuenow={height}
        aria-valuetext={t("타임라인 높이 {height}px", { height })}
        title={t("드래그하거나 위·아래 방향키로 높이 조절 · 두 번 클릭하여 기본 높이")}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { pointerId: event.pointerId, startY: event.clientY, height };
          setResizing(true);
        }}
        onPointerMove={event => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const nextHeight = clampHeight(drag.height + drag.startY - event.clientY);
          setLayout(current => current.height === nextHeight ? current : { ...current, height: nextHeight });
        }}
        onPointerUp={event => {
          if (dragRef.current?.pointerId !== event.pointerId) return;
          dragRef.current = null;
          setResizing(false);
          event.currentTarget.releasePointerCapture(event.pointerId);
          saveLayout(latestLayout.current);
        }}
        onPointerCancel={() => { dragRef.current = null; setResizing(false); }}
        onLostPointerCapture={() => { dragRef.current = null; setResizing(false); }}
        onDoubleClick={() => commitLayout({ ...layout, height: clampHeight(DEFAULT_HEIGHT) })}
        onKeyDown={event => {
          const step = event.shiftKey ? 40 : 16;
          const nextHeight = event.key === "ArrowUp" ? height + step
            : event.key === "ArrowDown" ? height - step
              : event.key === "Home" ? MIN_HEIGHT
                : event.key === "End" ? maxHeight : null;
          if (nextHeight === null) return;
          event.preventDefault();
          commitLayout({ ...layout, height: clampHeight(nextHeight) });
        }}
      ><span /></div>}
      <div className="timeline-heading">
        <h2>{t("타임라인")}</h2>
        {!collapsed && <div className="timeline-overview" role="slider" tabIndex={0}
          aria-label={t("전체 영상에서 보기 범위 이동")} title={t("전체 영상에서 보기 범위 이동")+" · "+help}
          aria-valuemin={0} aria-valuemax={Math.ceil(duration)}
          onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); moveOverview(e.currentTarget,e.clientX); }}
          onPointerMove={e => { if(e.currentTarget.hasPointerCapture(e.pointerId)) moveOverview(e.currentTarget,e.clientX); }}
          onKeyDown={e => {
            const el = scrollRef.current;
            if (!el || !["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
            e.preventDefault(); setFollow(false);
            if (e.key === "Home" || e.key === "End") center(e.key === "Home" ? 0 : duration);
            else el.scrollLeft += (e.key === "ArrowLeft" ? -1 : 1) * el.clientWidth * .5;
          }}>
          {cuts.map(c => <i key={c.id} style={{left:c.start/duration*100+"%",width:(c.end-c.start)/duration*100+"%"}}/>)}
          <div className="timeline-window" ref={rangeRef}/>
          <span style={{left:time/duration*100+"%"}}/>
        </div>}
        <div className="timeline-heading-actions">
          {!collapsed&&<>
            <button className="timeline-word-action" aria-pressed={snap && hasWords} disabled={!hasWords}
              aria-label={t("단어 맞춤")} title={t("자막 경계를 드래그하면 같은 화자의 단어 경계에 맞춥니다.")}
              onClick={() => setSnap(!snap)}><Magnet size={14}/><span>{t("단어 맞춤")}</span></button>
            <button className="timeline-word-action" disabled={!hasWords || !project.duration}
              aria-label={t("발화 공백 검토")} title={t("발화 공백 검토")} onClick={() => { stopRange?.(); setGapReview(project); }}>
              <AudioLines size={14}/><span>{t("발화 공백 검토")}</span>
            </button>
            {!!media&&media.audioTracks.length>1&&<select aria-label={t("파형 오디오 트랙")} disabled={waveBusy} value={audioTrack} onChange={e=>{setAudioTrack(Number(e.target.value));setWaveform(false);}}>{media.audioTracks.map(track=><option key={track.index} value={track.index}>{track.label}</option>)}</select>}
            <button disabled={!file||waveBusy} aria-pressed={waveform} onClick={()=>waveform ? setWaveform(false) : void loadWaveform()}>{t(waveBusy?"파형 준비 중":waveform?"파형 숨기기":"파형 불러오기")}</button>
          </>}
          {!collapsed && <div className="timeline-zoom-controls" title={help}>
          <button title={t("재생 위치로")} aria-label={t("재생 위치로")} onClick={()=>center(time)}><LocateFixed size={15}/></button>
          <button className="timeline-word-action" aria-pressed={follow} title={t("타임라인 재생 따라가기")}
            aria-label={t("타임라인 재생 따라가기")} onClick={()=>{if(!follow)center(time);setFollow(!follow);}}>{t("따라가기")}</button>
          <button disabled={!chosen} title={t("선택 자막 맞춤")} aria-label={t("선택 자막 맞춤")}
            onClick={()=>chosen && changeZoom(1,Math.min(duration,chosen.end-chosen.start+2),undefined,(chosen.start+chosen.end)/2)}><ScanLine size={15}/></button>
          <button
            aria-label={t("타임라인 축소")}
            disabled={zoom <= 1}
            onClick={() => changeZoom(zoom / 2)}
          >
            <ZoomOut size={15} />
          </button>
          <select aria-label={t("타임라인 확대 비율")} value={zoomValue} onChange={event => {
            const value = event.target.value;
            if (value.startsWith("s")) changeZoom(1,Number(value.slice(1)));
            else changeZoom(value==="full" ? 1 : Number(value));
          }}>
            <option value="full">{t("전체")}</option>
            {TIMELINE_SECONDS.filter(value => value < duration && duration/value <= limit).map(value =>
              <option key={"s"+value} value={"s"+value}>{value >= 60 ? t("{n}분 보기",{n:value/60}) : t("{n}초 보기",{n:value})}</option>)}
            {seconds && !TIMELINE_SECONDS.some(v=>v===seconds) ? <option value={zoomValue}>{t("{n}초 보기",{n:Number(seconds.toFixed(1))})}</option> : null}
            {!seconds && !TIMELINE_ZOOM_LEVELS.some(v=>v===zoom) && <option value={zoomValue}>{t("{n}초 보기",{n:Number((duration/zoom).toFixed(1))})}</option>}
            {TIMELINE_ZOOM_LEVELS.map(value => <option key={value} value={value}>{value}×</option>)}
          </select>
          <button
            aria-label={t("타임라인 확대")}
            disabled={zoom >= limit}
            onClick={() => changeZoom(zoom * 2)}
          >
            <ZoomIn size={15} />
          </button>
          </div>}
          <button
            className="timeline-collapse-button"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            aria-label={t(collapsed ? "타임라인 펼치기" : "타임라인 접기")}
            title={t(collapsed ? "타임라인 펼치기" : "타임라인 접기")}
            onClick={() => compactFocus ? setFocusExpanded(value => !value) : commitLayout({ ...layout, collapsed: !layout.collapsed })}
          >
            {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            <span>{t(collapsed ? "펼치기" : "접기")}</span>
          </button>
        </div>
      </div>
      <div ref={scrollRef} className="timeline-scroll" id={contentId} hidden={collapsed}>
        <div
          className="timeline-content"
          style={{ minWidth: zoom <= 64 && !seconds ? zoom * 100 + "%" : Math.ceil(zoom * width + 112) + "px" }}
        >
          <div
            ref={rulerRef}
            className="timeline-ruler"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              preview(
                Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * duration,
              );
            }}
          >
            <TimelineRuler duration={duration} preview={preview}/>
          </div>
          {!collapsed && <TimelinePlayhead videoRef={videoRef} playing={playing} time={time} duration={duration}/>}
          {!!project.notes.length && <NoteTimelineLane
            notes={project.notes}
            duration={duration}
            selected={selectedNote}
            preview={previewNote}
            onContextMenu={(id,anchor)=>openContext({kind:"note",id},anchor)}
          />}
          {waveform && media && !collapsed && <TimelineWaveform cache={waveCache} key={media.id+":"+audioTrack} media={media}
            track={audioTrack} onError={onError} duration={duration} preview={preview}/>}
          {!!project.cuts?.length&&<div className="timeline-lane cut-lane">
            <div className="lane-label">{t("제외 구간")}</div>
            <div className="lane-track">
              {cuts.map(cut=><button key={cut.id} className="cut-block" style={{left:`${cut.start/duration*100}%`,width:`${(cut.end-cut.start)/duration*100}%`}} title={`${formatTime(cut.start)} → ${formatTime(cut.end)}`} aria-label={t("제외 구간 {start}부터 {end}",{start:formatTime(cut.start),end:formatTime(cut.end)})} onClick={()=>preview(cut.start)}>{t("제외")}</button>)}
            </div>
          </div>}
          {lanes.map(s=><CaptionTimelineLane key={s.id} speaker={s} captions={captionGroups.get(s.id)??[]}
            duration={duration} mediaDuration={project.duration} time={time} selected={selected}
            showWords={!collapsed && (zoom >= 2 || seconds > 0)} snap={snap} previewWord={previewWord}
            preview={preview} onResize={changeBoundary} onRename={renameSpeaker}
            onContextMenu={(id,anchor)=>openContext({kind:"caption",id},anchor)}/>)}
        </div>
      </div>
      {gapReview && <TimelineGaps source={gapReview} current={project} update={update}
        previewRange={file ? previewRange : undefined} stopRange={stopRange} onClose={() => setGapReview(null)}/>}
      {contextMenu&&menuItem&&!collapsed&&<TimelineContextMenu anchor={contextMenu.anchor}
        title={`${formatTime(menuItem.start)} · ${menuItem.text || t("내용 없는 메모")}`}
        canMove={!!movePlan?.changed} adjustedStart={movePlan?.adjusted ? movePlan.start : null}
        onEdit={()=>contextAction("edit")} onSeek={()=>contextAction("seek")} onMove={()=>contextAction("move")} onDelete={()=>contextAction("delete")}
        captionActions={contextCaptionIndex >= 0 && restructureCaption && <CaptionEditActions cursor={false} previous={contextCaptionIndex > 0} next={contextCaptionIndex < ordered.length - 1}
          onAction={action => { restructureCaption(contextMenu.target.id, action); setContextMenu(null); }} />}
        onClose={()=>setContextMenu(null)} />}
    </section>
  );
}
