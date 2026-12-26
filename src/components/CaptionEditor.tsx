import { useI18n } from "../i18n";
import { useImperativeHandle, type Ref, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  AudioLines,
  Search,
  Upload,
  Scissors,
  Combine,
  Trash2,
  Plus,
  Palette,
  Play,
  Rows3,
} from "lucide-react";
import { formatTime, parseTime, resolveCaptionStyle, type Caption, type Project } from "../domain";
import { readableSpeakerColor } from "../speakerColor";
import { THEME_PALETTES, useTheme } from "../theme";
import { CaptionStyleDialog } from "./CaptionStyleDialog";
import { addCaption, editCaption, bulkEditCaptions, replaceCaptionText,
  replacementCount, MAX_CAPTION_TEXT,
  type BulkCaptionAction } from "../editorOperations";
import { useCaptionVirtualList } from "../useCaptionVirtualList";
import { useCaptionFollow } from "../useCaptionFollow";
import { loadCaptionFollow, saveCaptionFollow } from "../captionFollow";
import { selectableSpeakers } from "../speakerOperations";
import { reviewReasonLabels, SPEECH_REVIEW_HINT } from "../reviewReasons";
import { captionColumnBounds, type CaptionColumn } from "../captionColumns";
import { useCaptionColumns } from "../useCaptionColumns";
import { CaptionColumnResizeHandle } from "./CaptionColumnResizeHandle";
import "./caption-editor-density.css";
import "./caption-virtual-list.css";
import "./caption-follow.css";
import "./caption-columns.css";
import { applyCaptionMerge, applyCaptionSplit, consecutiveCaptions, orderedCaptions, type CaptionEditAction, type CaptionEditRequest } from "../captionRestructure";
import { CaptionMergeDialog, CaptionSplitDialog } from "./CaptionRestructureDialog";
import { ContextMenu } from "./TimelineContextMenu";
import { CaptionEditActions } from "./CaptionEditActions";
import type { MediaSource } from "../mediaSource";
import { UtteranceDialog } from "./UtteranceDialog";
import type { TimelineMenuAnchor } from "../timelineContext";
import { timelineMenuAnchor } from "../timelineContext";

import { inReviewScope, matchesTab, nextInReview, reviewBatch, reviewCounts, reviewTabs, type ReviewControls, type ReviewReturn, type ReviewTab, type ReviewView } from "../reviewWorkflow";
import { rememberPosition } from "../reviewPosition";
import { adjacentCaptionId, formatShortcut, type ShortcutBindings } from "../shortcuts";
import { speakerReviewRange, protectedTarget, assignObservedSpeaker } from "../speakerReview";
import "./review-workflow.css";

const DENSITY_STORAGE_KEY = "voicesubsep-caption-density-v1";
type CaptionDensity = "compact" | "comfortable";

function loadCaptionDensity(): CaptionDensity {
  try {
    return localStorage.getItem(DENSITY_STORAGE_KEY) === "comfortable"
      ? "comfortable"
      : "compact";
  } catch {
    return "compact";
  }
}

export function CaptionEditor({
  reviewFile, pauseMedia, controls, listen, bindings, onUndo, session=0, initialReview,
  onExtract, onLocate, onReviewSpeakers,
  project,
  update,
  preview,
  reveal,
  selected,
  setSelected,
  onImport,
  onError,
  time,
  playing = false,
  followSuspended = false,
  editRequest = null,
}: {
  session?: number;
  initialReview?: ReviewReturn;
  controls?: Ref<ReviewControls>;
  listen?: (start:number, end:number, repeat:boolean)=>void;
  bindings?: ShortcutBindings;
  onUndo?: ()=>void;
  reviewFile?: MediaSource | null;
  pauseMedia?: () => void;
  onReviewSpeakers?: () => void;
  onExtract?: () => void;
  onLocate?: (id: string, start: number) => void;
  project: Project;
  update: (fn: (p: Project) => Project) => void;
  preview: (time: number, captionId?: string) => void;
  reveal: { id: string } | null;
  selected: string | null;
  setSelected: (id: string | null) => void;
  onImport: () => void;
  onError: (s: string) => void;
  time: number;
  playing?: boolean;
  followSuspended?: boolean;
  editRequest?: CaptionEditRequest | null;
}) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const columnWidths = useCaptionColumns(() => onError(t("열 너비를 저장하지 못했습니다. 현재 창에서만 적용합니다.")));
  const listId = useId();
  const [boundary, setBoundary] = useState<{ project: Project; file: MediaSource; caption: Caption } | null>(null);
  useEffect(() => {
    setBoundary(current => current?.project.id === project.id &&
      current.project.captions === project.captions && current.file === reviewFile ? current : null);
  }, [project.id, project.captions, reviewFile]);
  const priorView=initialReview?.view;
  const [tab, setTab] = useState<ReviewTab>(priorView?.tab ?? "all");
  const [range,setRange] = useState<ReviewView["range"]>(priorView?.range ?? null);
  const [reason,setReason] = useState<ReviewView["reason"]>(priorView?.reason ?? "");
  const [detail,setDetail] = useState(priorView?.detail ?? false);
  const [filters,setFilters] = useState(false);
  const [editing,setEditing] = useState(false);
  const [repeat,setRepeat] = useState(false);
  const [autoListen,setAutoListen] = useState(false);
  const [pinned,setPinned] = useState<string|null>(null);
  const [atEnd,setAtEnd] = useState(false);
  const targetOffset=useRef<number|undefined>(initialReview?.id===selected ? priorView?.offset : undefined);
  const focusNext=useRef(false);
  const undoViews=useRef(new WeakMap<Project,{id:string;view:ReviewView;search:string;focus:boolean}>());
  const [search, setSearch] = useState(initialReview?.query ?? "");
  const [speakerFilter, setSpeakerFilter] = useState(priorView?.speaker ?? "all");
  const [styleCaptionId, setStyleCaptionId] = useState<string | null>(null);
  const [density, setDensity] = useState<CaptionDensity>(loadCaptionDensity);
  const [followPlayback, setFollowPlayback] = useState(()=>priorView?.follow ?? loadCaptionFollow());
  const [focusedCaptionId, setFocusedCaptionId] = useState<string|null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [rowReveal, setRowReveal] = useState(reveal);
  const [bulkSpeaker, setBulkSpeaker] = useState("");
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [replaceScope, setReplaceScope] = useState<"selected" | "filtered">("selected");
  const [bulkNotice, setBulkNotice] = useState("");
  const cursor = useRef<{ id: string; text: string; offset: number } | null>(null);
  const [changeDialog, setChangeDialog] = useState<null | { project: Project; captions: Caption[]; action: CaptionEditAction; cursor?: number }>(null);
  const [context, setContext] = useState<{ id: string; anchor: TimelineMenuAnchor } | null>(null);
  const styleCaption = useMemo(() => styleCaptionId ? project.captions.find(c => c.id === styleCaptionId) : undefined, [project.captions, styleCaptionId]);
  const styleSpeaker = project.speakers.find((s) => s.id === styleCaption?.speakerId);
  const revealed = useRef<typeof reveal>(null);
  const speakerOptions = useMemo(()=>selectableSpeakers(project),[project.speakers,project.speakerCount,project.captions]);
  const speakerById = useMemo(() => new Map(project.speakers.map((speaker) => [speaker.id, speaker])), [project.speakers]);
  const sorted = useMemo(() => orderedCaptions(project.captions), [project.captions]);
  const matching = useMemo(() => {
    const q=search.toLowerCase();
    return sorted.filter(c => inReviewScope(c,{speaker:speakerFilter,reason,range:null}) &&
      (!q || c.text.toLowerCase().includes(q) || (speakerById.get(c.speakerId??"")?.name??t("미배정")).toLowerCase().includes(q)));
  },[sorted, speakerFilter, reason, search, speakerById, t]);
  const scope = useMemo(()=>range
    ? matching.filter(c=>inReviewScope(c,{speaker:"all",reason:"",range}))
    : matching,[matching,range]);
  const counts = useMemo(()=>reviewCounts(scope),[scope]);
  const totals = useMemo(()=>reviewCounts(sorted),[sorted]);
  const visible = useMemo(() => {
    const rows=scope.filter(c=>matchesTab(c,tab));
    const keep=pinned===selected ? pinned : focusedCaptionId;
    if(!keep || rows.some(c=>c.id===keep))return rows;
    const ids=new Set(rows.map(c=>c.id));
    return sorted.filter(c=>c.id===keep || ids.has(c.id));
  }, [sorted,scope,tab,pinned,selected,focusedCaptionId]);
  const visibleIds = useMemo(()=>visible.map(caption=>caption.id),[visible]);
  const virtual = useCaptionVirtualList(visibleIds,project.id,density,focusedCaptionId,setFocusedCaptionId,columnWidths.measurementKey);
  const {listRef,rows}=virtual;
  const follow = useCaptionFollow({ enabled: followPlayback, playing, suspended: followSuspended || boundary !== null || styleCaptionId !== null || changeDialog !== null || context !== null || columnWidths.resizing, time, captions: visible, layout: virtual.layout, listRef, reveal: rowReveal, revealIndex: virtual.revealIndex });
  const checkedIds = useMemo(() => new Set(visible.filter((caption) => checked.has(caption.id)).map((caption) => caption.id)), [visible, checked]);
  const replaceIds = useMemo(()=>replaceScope === "selected" ? checkedIds : new Set(visibleIds),[replaceScope,checkedIds,visibleIds]);
  const replaceCount = useMemo(()=>replacementCount(visible, replaceIds, find),[visible,replaceIds,find]);
  function resetFilterView() { setPinned(null); setAtEnd(false); virtual.reset(); setFocusedCaptionId(null); setChecked(new Set()); setRowReveal(null); setBulkNotice(""); }
  function run(change: (project: Project) => Project) {
    try { update(change); return true; }
    catch (error) { onError(t((error as Error).message)); return false; }
  }
  function bulk(action: BulkCaptionAction) {
    if (!checkedIds.size) return;
    if (run((previous) => bulkEditCaptions(previous, checkedIds, action))) {
      setBulkNotice(t("{count}개 자막에 적용했습니다. 실행 취소로 되돌릴 수 있습니다.", { count: checkedIds.size }));
      if (action.kind === "delete") { setChecked(new Set()); setSelected(null); }
    }
  }
  function locate(caption: Caption) {
    if (onLocate) onLocate(caption.id, caption.start);
    else { setSelected(caption.id); setRowReveal({ id: caption.id }); }
  }
  const positionView = (id:string):ReviewView => {
    const row=rows.current.get(id), list=listRef.current;
    const offset=row && list ? row.getBoundingClientRect().top-list.getBoundingClientRect().top : undefined;
    return {tab,range,speaker:speakerFilter,reason,detail,follow:followPlayback,offset};
  };
  function clearFilters(){
    setSearch("");setReason("");setRange(null);setSpeakerFilter("all");setTab("all");
    resetFilterView();
  }
  function clearConditions(){
    const id=current?.id??selected;
    const caption=id && sorted.find(c=>c.id===id);
    const offset=caption ? positionView(caption.id).offset : undefined;
    clearFilters();
    setFilters(false);
    if(caption){
      if(matchesTab(caption,tab))setTab(tab);
      targetOffset.current=offset;
      setRowReveal({id:caption.id});
    }
  }
  function changeReviewTab(value:ReviewTab) {
    if(tab===value && !atEnd)return;
    const list=listRef.current;
    const index=selected ? virtual.layout.indexById.get(selected) : undefined;
    const top=list?.scrollTop??0;
    const anchor=index!==undefined && virtual.layout.offsets[index+1]>top &&
      virtual.layout.offsets[index]<top+(list?.clientHeight??0) ? visible[index] : visible[virtual.layout.indexAt(top)];
    const filtered=scope.filter(c=>matchesTab(c,value));
    const target=filtered.find(c=>c.id===anchor?.id) ?? filtered.find(c=>c.start>=(anchor?.start??0)) ?? filtered[0];
    resetFilterView();setTab(value);setEditing(false);
    setSelected(target?.id??null);
    if(target)setRowReveal({id:target.id});
  }
  function restore(id:string, view?:ReviewView, query="", undo=false){
    const c=sorted.find(c=>c.id===id);
    clearFilters();
    if(c && view && (undo || (inReviewScope(c,view) && matchesTab(c,view.tab)))){
      if(undo)setPinned(id);
      setTab(view.tab);setRange(view.range);setSpeakerFilter(view.speaker);setReason(view.reason);
      setDetail(view.detail);setFollowPlayback(view.follow);setSearch(query);targetOffset.current=view.offset;
    }
    if(c){setSelected(id);setRowReveal({id});}
  }
  function playContext(c:Caption){
    if(!listen || !reviewFile)return;
    const span=speakerReviewRange(c,project.duration);
    listen(span.start,span.end,repeat);
  }
  function advance(c:Caption, action:"done"|"later"|"skip"|"release"){
    const next=nextInReview(visible,c.id,tab);
    const view=positionView(c.id);
    const input=document.activeElement;
    const focus=!!input?.matches("textarea[data-caption-text]");
    if(action!=="skip"){
      if(!edit(c.id,{reviewed:action==="done",deferred:action==="later"}))return;
      undoViews.current.set(project,{id:c.id,view,search,focus});
    }
    setPinned(null);setFocusedCaptionId(null);setBulkNotice("");
    if(action==="release" && tab!=="deferred")return;
    if(next){
      setAtEnd(false);targetOffset.current=view.offset;focusNext.current=focus;
      locate(next);
      if(autoListen)playContext(next);
    } else {
      pauseMedia?.();setAtEnd(true);
      if(action!=="skip" && tab!=="all"){
        setSelected(null);
        const pending=sorted.find(row=>row.id!==c.id && matchesTab(row,"pending"));
        if(pending)rememberPosition(project,pending.id,undefined,{...view,tab:"pending",range:null,reason:"",speaker:"all"});
      }
    }
  }
  function batch(afterId?:string){
    const remaining=reviewBatch(sorted,matching,tab,afterId ? {after:afterId} : {from:selected});
    if(!remaining.length)return;
    resetFilterView();
    setRange({kind:"batch",ids:remaining.map(c=>c.id)});
    setSelected(remaining[0].id);
    setRowReveal({id:remaining[0].id});
  }
  function timeRange(start:number){
    const range={kind:"time",start} as const;
    const target=matching.find(c=>matchesTab(c,tab) && inReviewScope(c,{speaker:"all",reason:"",range}));
    resetFilterView();
    setRange(range);
    setSelected(target?.id??null);
    if(target)setRowReveal({id:target.id});
  }
  function insertCaption() {
    const id = crypto.randomUUID();
    if (run(previous => addCaption(previous, time, t("새 자막"), id))) {
      setSelected(id); setRowReveal({ id });
    }
  }
  function toggleDensity() {
    const next = density === "compact" ? "comfortable" : "compact";
    setDensity(next);
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // The current view still works when device storage is unavailable.
    }
  }
  useLayoutEffect(() => { setRowReveal(reveal); }, [reveal]);
  useLayoutEffect(() => {
    // A once-used extra identity can disappear from the available choices after
    // reassignment. Do not leave a hidden filter or bulk target selected.
    if(speakerFilter!=="all"&&speakerFilter!=="none"&&!speakerOptions.some(speaker=>speaker.id===speakerFilter)) {
      setSpeakerFilter("all");resetFilterView();
    }
    if(bulkSpeaker&&!speakerOptions.some(speaker=>speaker.id===bulkSpeaker))setBulkSpeaker("");
  },[speakerOptions,speakerFilter,bulkSpeaker]);
  useLayoutEffect(() => {
    if (!rowReveal || revealed.current === rowReveal) return;
    const row = rows.current.get(rowReveal.id);
    const list = listRef.current;
    if (!project.captions.some((c) => c.id === rowReveal.id)) {
      revealed.current = rowReveal;
      return;
    }
    const index = visible.findIndex((caption) => caption.id === rowReveal.id);
    if (index < 0) {
      setTab("all");setRange(null);setReason("");
      setSearch("");
      setSpeakerFilter("all");
      setChecked(new Set());
      return;
    }
    if (!row) {
      virtual.revealIndex(index);
      return;
    }
    if (list && row) {
      // Scroll only the caption list, keeping the player and timeline in place.
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const maxTop=Math.max(0,list.clientHeight-row.clientHeight);
      const desired=targetOffset.current;
      list.scrollTop += offset - (desired===undefined ? maxTop/2 : Math.max(0,Math.min(maxTop,desired)));
      targetOffset.current=undefined;
      if(focusNext.current)row.querySelector("textarea")?.focus({preventScroll:true});
      focusNext.current=false;
    }
    revealed.current = rowReveal;
  }, [rowReveal, visible, virtual.layout, virtual.indexes.join(","), project.captions]);
  const current = visible.find((c) => c.id === selected);
  const following = current && sorted[sorted.indexOf(current) + 1];
  const next = following && visible.includes(following) ? following : undefined;
  function openChange(action: CaptionEditAction, id = selected) {
    const caption = project.captions.find(item => item.id === id);
    if (!caption && action !== "mergeSelected") return;
    try {
      let captions = caption ? [caption] : [];
      if (action === "mergeSelected") captions = consecutiveCaptions(project, [...checkedIds]);
      else if (action === "mergePrevious" || action === "mergeNext") {
        const neighbor = sorted[sorted.indexOf(caption!) + (action === "mergePrevious" ? -1 : 1)];
        if (!neighbor || !visible.includes(neighbor)) throw new Error("현재 필터에서 합칠 이웃 자막이 없습니다.");
        captions = consecutiveCaptions(project, [caption!.id, neighbor.id]);
      }
      const caret = cursor.current;
      setChangeDialog({ project, captions, action, cursor: caret?.id === caption?.id && caret?.text === caption?.text ? caret?.offset : undefined });
      setContext(null);
    } catch (error) { onError(t((error as Error).message)); }
  }
  const openChangeRef = useRef(openChange); openChangeRef.current = openChange;
  useEffect(() => { if (editRequest) openChangeRef.current(editRequest.action, editRequest.id); }, [editRequest]);
  useEffect(() => { setChangeDialog(null); setContext(null); cursor.current = null; }, [project.id]);
  const menuCaption = context && project.captions.find(caption => caption.id === context.id);
  const menuIndex = menuCaption ? sorted.indexOf(menuCaption) : -1;
  function edit(id: string, change: Partial<Caption>) {
    if(change.reviewed===undefined && selected===id)setPinned(id);
    else if(change.reviewed!==undefined)setPinned(null);
    return run((p) => ({
      ...p,
      captions: p.captions.map((c) => (c.id === id ? editCaption(c, change) : c)),
    }));
  }
  function editTime(
    c: Caption,
    field: "start" | "end",
    value: string,
    input: HTMLInputElement,
  ) {
    try {
      const parsed = parseTime(value);
      const start = field === "start" ? parsed : c.start;
      const end = field === "end" ? parsed : c.end;
      if (end <= start)
        throw new Error(t("종료 시간은 시작 시간보다 뒤여야 합니다."));
      if (project.mediaName && project.duration > 0 && end > project.duration)
        throw new Error(t("자막 시간은 연결된 미디어 길이 안에 있어야 합니다."));
      if (parsed !== c[field]) { edit(c.id, { [field]: parsed }); setRowReveal({ id: c.id }); }
    } catch (error) {
      input.value = formatTime(c[field]);
      onError(t((error as Error).message));
    }
  }
  const activeFilters=!!(reason || range || search || speakerFilter!=="all");
  const index=current ? sorted.indexOf(current) : -1;
  const keyHint=(name:"finishReview"|"deferReview"|"listenReview")=>bindings?.[name] ? formatShortcut(bindings[name]) : "";
  useImperativeHandle(controls,()=>({
    capture(){
      const anchor=current ?? visible.find(c=>c.start<=time && c.end>time) ?? visible[0];
      return {id:anchor?.id ?? null,view:positionView(anchor?.id ?? ""),query:search};
    },
    adjacent:direction=>adjacentCaptionId(visible,selected,time,direction),
    command(action){
      if(!current || boundary || context || changeDialog || styleCaptionId)return false;
      if(action==="listenReview")playContext(current);
      else if (!current.reviewed && !(action==="deferReview" && current.deferred))
        advance(current,action==="finishReview"?"done":"later");
      return true;
    },
    resume:restore,
    start(){
      clearFilters();setTab("pending");setDetail(true);
      const c=sorted.find(c=>matchesTab(c,"pending"));
      if(c){setSelected(c.id);setRowReveal({id:c.id});}
    }
  }));
  useLayoutEffect(()=>{
    const prior=undoViews.current.get(project);
    if(prior){undoViews.current.delete(project);focusNext.current=prior.focus;restore(prior.id,prior.view,prior.search,true);}
  },[project]);
  useEffect(()=>{
    if(current)rememberPosition(project,current.id,undefined,positionView(current.id));
  },[current?.id,tab,speakerFilter,reason,range,detail,followPlayback,project.id,project.mediaIdentity?.sha256]);
  const batchEnd=atEnd && range?.kind==="batch" ? range.ids.at(-1) : undefined;
  const hasNextBatch=!!batchEnd && reviewBatch(sorted,matching,tab,{after:batchEnd}).length>0;
  const position = current ? visible.indexOf(current) + 1 : 0;
  return (
    <section ref={columnWidths.editorRef} style={columnWidths.style} className={`caption-editor caption-columns-resizable caption-density-${density}${columnWidths.resizing ? " caption-columns-dragging" : ""}`} aria-label={t("자막 편집")}>
      {!!project.captions.length && <>
      <div className="caption-toolbar">
        <div className="tabs">
          {(Object.keys(reviewTabs) as ReviewTab[]).map(key=><button key={key} className={tab===key?"active":""}
            aria-pressed={tab===key} onClick={()=>changeReviewTab(key)}>{t(reviewTabs[key])}<span>{counts[key]}</span></button>)}
        </div>
        <div className="caption-tools">
          <button aria-expanded={filters} className={activeFilters?"active-filter":""} onClick={()=>{setFilters(!filters);setEditing(false);}}>{t("필터")}{activeFilters?" •":""}</button>
          <button aria-expanded={editing} onClick={()=>{setEditing(!editing);setFilters(false);if(!editing)setDetail(false);}}>{t("편집 도구")}{checkedIds.size?" "+checkedIds.size:""}</button>
          {activeFilters && !filters && <div className="review-chips">
            {speakerFilter!=="all" && <span>{speakerById.get(speakerFilter)?.name??t("미배정")}</span>}
            {reason && <span>{t(reviewReasonLabels[reason])}</span>}
            {range && <span>{range.kind==="batch"?t("다음 20개"):formatTime(range.start)+" – "+formatTime(range.start+600)}</span>}
            <button onClick={clearConditions}>{t("필터 해제")}</button>
          </div>}
          <label className="search">
            <Search size={15} />
            <input
              aria-label={t("자막 검색")}
              placeholder={t("자막 내용, 이름으로 검색")}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                resetFilterView();
                if(!e.target.value && selected && sorted.some(c=>c.id===selected && matchesTab(c,tab)
                  && inReviewScope(c,{speaker:speakerFilter,reason,range})))setRowReveal({id:selected});
              }}
            />
          </label>
        </div>
      </div>
      <div hidden={!filters} className="review-filters">
          <select
            aria-label={t("인물 필터")}
            value={speakerFilter}
            onChange={(e) => { setSpeakerFilter(e.target.value); resetFilterView(); }}
          >
            <option value="all">{t('모든 인물')}</option>
            <option value="none">{t('미배정')}</option>
            {speakerOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        <select aria-label={t("검수 사유")} value={reason} onChange={e=>{setReason(e.target.value as ReviewView["reason"]);resetFilterView();}}>
          <option value="">{t("모든 검수 사유")}</option>
          {Object.entries(reviewReasonLabels).map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}
        </select>
        <button aria-pressed={range?.kind==="batch"} onClick={()=>batch()}>{t("다음 20개")}</button>
        <button aria-pressed={range?.kind==="time"} onClick={()=>timeRange(time)}>{t("현재부터 10분")}</button>
        <button onClick={clearConditions}>{t("필터 해제")}</button>
      </div>
      <div hidden={!editing} className="edit-actions review-tools">
          <button
            className="caption-density-toggle"
            aria-label={t("자막 간격 촘촘하게")}
            aria-pressed={density === "compact"}
            title={density === "compact" ? t("자막 간격을 넓게 보기") : t("자막 간격을 촘촘하게 보기")}
            onClick={toggleDensity}
          >
            <Rows3 size={15} />
            <span>{t("촘촘하게")}</span>
          </button>
          <button title={t("SRT 가져오기")} aria-label={t("SRT 가져오기")} onClick={onImport}>
            <Upload size={15} />
            <span>{t('SRT 가져오기')}</span>
          </button>
          <button disabled={!current} onClick={() => openChange("splitCursor")}>
            <Scissors size={14} />{t('나누기')}</button>
          <button
            disabled={!current}
            onClick={() => current && setStyleCaptionId(current.id)}
            title={t("선택한 자막 한 개의 스타일")}
          >
            <Palette size={14} />{t('자막 스타일')}</button>
          <button
            disabled={checkedIds.size < 2 && (!current || !next)}
            onClick={() => openChange(checkedIds.size >= 2 ? "mergeSelected" : "mergeNext")}
            title={t("선택한 여러 자막 또는 다음 자막과 합칩니다.")}
          >
            <Combine size={14} />{t('합치기')}</button>
          <button
            disabled={!current}
            onClick={() => {
              run((p) => ({
                ...p,
                captions: p.captions.filter((c) => c.id !== current?.id),
              }));
              setSelected(null);
            }}
          >
            <Trash2 size={14} />{t('삭제')}</button>
          <button onClick={insertCaption}>
            <Plus size={14} />{t('자막')}</button>
        </div>
      <div className="caption-navigation">
        <span className="caption-position" title={t("필터 결과 {count}개", { count: visible.length })}>{position || "–"} / {visible.length}</span>
        <button aria-pressed={detail && !atEnd} onClick={()=>{setDetail(atEnd||!detail);setAtEnd(false);setEditing(false);}}>{t("상세")}</button>
        {reviewFile && <button title={keyHint("listenReview")} disabled={!current} onClick={()=>current && playContext(current)}>{t("앞뒤 듣기")}</button>}
        <button title={current?.deferred?t("보류 해제"):keyHint("deferReview")} disabled={!current || current.reviewed} onClick={()=>{
          if(!current)return;
          if(current.deferred)advance(current,"release");
          else advance(current,"later");
        }}>{t(current?.deferred?"보류 해제":"보류 후 다음")}</button>
        <button className="finish-review" disabled={!current || current.reviewed} title={keyHint("finishReview")}
          onClick={()=>current && advance(current,"done")}><Check size={14}/>{t("완료 후 다음")}</button>
        <button onClick={()=>{if(current)advance(current,"skip");else if(visible[0])locate(visible[0]);}} disabled={!visible.length}>{t("다음")}</button>
        <button className="caption-follow-toggle" aria-pressed={followPlayback && !follow.held} title={t("목록을 직접 스크롤하면 추적이 멈춥니다. 다시 누르면 재생 위치로 돌아갑니다.")} onClick={() => {
          if (follow.held) { follow.resume(); return; }
          const next = !followPlayback;
          if (next) follow.resume();
          setFollowPlayback(next);
          if (!saveCaptionFollow(next)) onError(t("재생 따라가기 설정을 저장하지 못했습니다. 현재 창에서만 적용합니다."));
        }}>{t(follow.held ? "따라가기 재개" : "재생 따라가기")}</button>
      </div>
      {detail && !atEnd && <div className="review-detail">
        {current ? <>
          <div className="review-context">
            {sorted[index-1] && <p>{sorted[index-1].text}</p>}
            <strong>{formatTime(current.start)} · {current.text}</strong>
            {sorted[index+1] && <p>{sorted[index+1].text}</p>}
          </div>
          {current.speakerId===null && !!current.speakerEvidence?.activity.length && <div className="review-activity">
            {current.speakerEvidence.activity.slice().sort((a,b)=>b.coverage-a.coverage).map(a=>
              <button key={a.speakerId} disabled={protectedTarget(current) || a.overlapSeconds<=0}
                onClick={()=>{
                  if(run(p=>assignObservedSpeaker(p,{project,session},session,current.id,a.speakerId)))setPinned(current.id);
                }}>{speakerById.get(a.speakerId)?.name} {Number((a.coverage*100).toFixed(1))}%</button>)}
            <small>{t("활동 중첩량이며 정답 확률이 아닙니다.")}</small>
          </div>}
        </>:<small>{t("자막을 선택하세요.")}</small>}
        <div className="review-options">
          {reviewFile && <>
            <label><input type="checkbox" checked={repeat} onChange={e=>{setRepeat(e.target.checked);pauseMedia?.();}}/>{t("반복 듣기")}</label>
            <label><input type="checkbox" checked={autoListen} onChange={e=>setAutoListen(e.target.checked)}/>{t("다음 자동 재생")}</label>
          </>}
        {reviewFile && <button disabled={!visible.length} onClick={() => {
          const caption = current ?? visible[0];
          if (!caption) return;
          pauseMedia?.();
          setSelected(caption.id);
          setBoundary({ project, file: reviewFile, caption });
        }}>{t("발화 경계 검수")}</button>}
          {!!totals.unassigned && onReviewSpeakers && <button aria-haspopup="dialog" onClick={onReviewSpeakers}>{t("미배정 보완 검토")}</button>}
          {onUndo && <button onClick={onUndo}>{t("실행 취소")}</button>}
        </div>
      </div>}
      {atEnd && <div className="review-finish" role="status">
        {t("목록 끝 · 전체 검수 필요 {pending}개 · 보류 {later}개",{pending:totals.pending,later:totals.deferred})}
        {hasNextBatch &&
          <button onClick={()=>batch(batchEnd)}>{t("다음 20개")}</button>}
        {!!totals.pending && <button onClick={()=>{
          const remaining=scope.find(c=>matchesTab(c,"pending"));
          if(!remaining)clearFilters();
          const c=remaining??sorted.find(c=>matchesTab(c,"pending"));
          if(c){setAtEnd(false);setTab("pending");locate(c);}
        }}>{t("남은 항목 보기")}</button>}
        {!!totals.deferred && <button onClick={()=>{clearFilters();setTab("deferred");const c=sorted.find(c=>c.deferred);if(c)locate(c);}}>{t("보류 모아보기")}</button>}
        {onUndo && <button onClick={onUndo}>{t("실행 취소")}</button>}
        <button aria-label={t("닫기")} onClick={()=>setAtEnd(false)}>×</button>
      </div>}
      <details hidden={!editing && !checkedIds.size} className="caption-bulk-tools">
        <summary>{t("여러 자막 편집 · 찾기/바꾸기")}{checkedIds.size > 0 && ` · ${t("선택 {count}개", { count: checkedIds.size })}`}</summary>
        <div className="caption-bulk-actions">
          <button onClick={() => setChecked(new Set(visible.map((caption) => caption.id)))} disabled={!visible.length}>{t("필터 결과 모두 선택")}</button>
          <button onClick={() => setChecked(new Set())} disabled={!checkedIds.size}>{t("선택 해제")}</button>
          <label>{t("일괄 인물")}<select aria-label={t("일괄 인물")} value={bulkSpeaker} onChange={(event) => setBulkSpeaker(event.target.value)}>
            <option value="">{t("미배정")}</option>{speakerOptions.map((speaker) => <option value={speaker.id} key={speaker.id}>{speaker.name}</option>)}
          </select></label>
          <button disabled={!checkedIds.size} onClick={() => bulk({ kind: "speaker", speakerId: bulkSpeaker || null })}>{t("인물 적용")}</button>
          <button disabled={!checkedIds.size} onClick={() => bulk({ kind: "review", reviewed: true })}>{t("선택 검수 완료")}</button>
          <button disabled={!checkedIds.size} onClick={() => bulk({ kind: "review", reviewed: false })}>{t("선택 검수 취소")}</button>
          <button disabled={!checkedIds.size} onClick={() => bulk({ kind: "delete" })}>{t("선택 자막 삭제")}</button>
        </div>
        <div className="caption-replace-controls">
          <label>{t("찾을 내용")}<input aria-label={t("찾을 내용")} value={find} maxLength={MAX_CAPTION_TEXT} onChange={(event) => setFind(event.target.value)} /></label>
          <label>{t("바꿀 내용")}<input aria-label={t("바꿀 내용")} value={replacement} maxLength={MAX_CAPTION_TEXT} onChange={(event) => setReplacement(event.target.value)} /></label>
          <label>{t("바꾸기 범위")}<select aria-label={t("바꾸기 범위")} value={replaceScope} onChange={(event) => setReplaceScope(event.target.value as typeof replaceScope)}>
            <option value="selected">{t("선택한 자막")}</option><option value="filtered">{t("현재 필터 결과")}</option>
          </select></label>
          <button disabled={!find || replaceCount === 0} onClick={() => {
            if (run((previous) => replaceCaptionText(previous, replaceIds, find, replacement)))
              setBulkNotice(t("{count}개 자막에 적용했습니다. 실행 취소로 되돌릴 수 있습니다.", { count: replaceCount }));
          }}>{t("{count}개 자막 바꾸기", { count: replaceCount })}</button>
        </div>
        <p className="muted">{t("대소문자를 구분해 입력한 글자 그대로 바꿉니다. 필터를 바꾸면 선택을 해제합니다.")}</p>
      </details>
      {bulkNotice && <p className="caption-bulk-notice" role="status">{bulkNotice}</p>}
      <div className="caption-columns">
        {(["time", "speaker"] as const).map((column: CaptionColumn) => <span key={column} className="caption-column-heading">
          {t(column === "time" ? "시간" : "인물")}
          <CaptionColumnResizeHandle label={column === "time" ? "시간 열 너비" : "인물 열 너비"}
            value={columnWidths.layout[column]} {...captionColumnBounds(columnWidths.layout,column)} controls={listId}
            onBegin={columnWidths.begin} onChange={width => columnWidths.change(column,width)}
            onCommit={width => columnWidths.commit(column,width)} onCancel={columnWidths.cancel} onReset={() => columnWidths.reset(column)} />
        </span>)}
        <span>{t('자막')}</span>
        <span>{t('검수')}</span>
      </div>
      </>}
      <div className="caption-list" id={listId} ref={element => { listRef.current=element; columnWidths.listRef.current=element; }} onFocusCapture={virtual.onFocusCapture} onBlurCapture={virtual.onBlurCapture}>
        {visible.length === 0 ? (
          <div className="empty-state">
            {project.captions.length ? <>
              <strong>{t(tab==="pending" && !counts.pending ? "현재 조건에 남은 검수 항목이 없습니다." : "조건에 맞는 자막이 없습니다")}</strong>
              <button onClick={clearFilters}>{t("전체 자막 보기")}</button>
            </> : <>
              <strong>{t(reviewFile ? "원본이 연결되었습니다" : "자막 작업 시작")}</strong>
              <p>{t("분석 후 결과를 적용하면 상단 SRT로 바로 저장할 수 있습니다.")}</p>
              <div className="caption-start">
                <button className="primary" disabled={!onExtract} onClick={onExtract}><AudioLines size={16}/>{t(reviewFile ? "자막 추출" : "파일 선택 후 자막 추출")}</button>
                <button onClick={onImport}><Upload size={15}/>{t("SRT 가져오기")}</button>
                <button onClick={insertCaption}><Plus size={15}/>{t("직접 입력")}</button>
              </div>
            </>}
          </div>
        ) : (
          <div className="caption-virtual-space" style={{height:virtual.layout.total}} role="list" aria-label={t("자막 편집")}>
          {virtual.indexes.map((index) => {const c=visible[index]!;return (
            <div
              key={c.id}
              ref={virtual.rowRef(c.id)}
              data-caption-id={c.id}
              role="listitem" aria-posinset={index+1} aria-setsize={visible.length}
              style={{transform:`translateY(${virtual.layout.offsets[index]}px)`}}
              className={`caption-row ${selected === c.id ? "selected" : ""} ${c.start <= time && c.end > time ? "current" : ""}`}
              onClick={() => {setSelected(c.id);setAtEnd(false);}}
              onFocusCapture={() => {setSelected(c.id);setAtEnd(false);}}
              onContextMenu={event => {
                event.preventDefault(); setSelected(c.id);
                setContext({ id: c.id, anchor: { x: event.clientX, y: event.clientY, trigger: event.target as HTMLElement } });
              }}
              onKeyDown={event => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault(); event.stopPropagation(); setSelected(c.id);
                  setContext({ id: c.id, anchor: timelineMenuAnchor(event.target as HTMLElement) });
                }
              }}
            >
              <div className="caption-times">
                <button
                  className="seek-button"
                  aria-label={t("{time} 구간 재생", { time: formatTime(c.start) })}
                  onClick={(e) => {
                    e.stopPropagation();
                    preview(c.start, c.id);
                  }}
                >
                  <Play size={13} className="caption-seek-icon" aria-hidden="true" />
                  <span className="caption-seek-time">{formatTime(c.start).slice(0, 8)}</span>
                </button>
                <input
                  key={`s${c.start}`}
                  aria-label={t("시작 시간 {id}", { id: c.id })}
                  defaultValue={formatTime(c.start)}
                  onBlur={(e) => editTime(c, "start", e.target.value, e.target)}
                />
                <input
                  key={`e${c.end}`}
                  aria-label={t("종료 시간 {id}", { id: c.id })}
                  defaultValue={formatTime(c.end)}
                  onBlur={(e) => editTime(c, "end", e.target.value, e.target)}
                />
              </div>
              <select
                className="caption-speaker"
                aria-label={t("화자 {id}", { id: c.id })}
                style={{
                  color: readableSpeakerColor(speakerById.get(c.speakerId ?? "")?.color,THEME_PALETTES[theme].surface),
                  backgroundColor: "var(--surface)",
                }}
                value={c.speakerId ?? ""}
                onChange={(e) =>
                  edit(c.id, {
                    speakerId: e.target.value || null,
                    reasons: e.target.value
                      ? c.reasons.filter((r) => r !== "unassigned")
                      : [...new Set([...c.reasons, "unassigned" as const])],
                  })
                }
              >
                <option value="">{t('미배정')}</option>
                {speakerOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name || t("이름 없음")}
                  </option>
                ))}
              </select>
              <div className="caption-content">
                {c.style && Object.keys(c.style).length > 0 && (
                  <span className="caption-style-marker">{t('개별 스타일')}</span>
                )}
                <textarea
                  data-caption-text="true"
                  aria-label={t("자막 내용 {id}", { id: c.id })}
                  value={c.text}
                  rows={density === "compact" ? 1 : 2}
                  maxLength={MAX_CAPTION_TEXT}
                  onSelect={event => { const input = event.currentTarget; cursor.current = { id: c.id, text: input.value, offset: input.selectionStart === input.selectionEnd ? input.selectionStart : -1 }; }}
                  onChange={(e) =>
                    edit(c.id, { text: e.target.value })
                  }
                />
                {c.deferred && <span className="review-held">{t("보류")}</span>}
                {c.reasons.length > 0 && !c.reviewed && (
                  <div className="review-reasons">
                    {c.reasons.map((r) => (
                      <span key={r} title={r === "speech_uncertain" ? t(SPEECH_REVIEW_HINT) : undefined}>{t(reviewReasonLabels[r] ?? r)}</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="caption-review-controls">
                <input type="checkbox" aria-label={t("자막 선택 {id}", { id: c.id })} checked={checkedIds.has(c.id)}
                  onClick={(event) => event.stopPropagation()} onChange={(event) => {
                    setChecked((previous) => { const next = new Set(previous); if (event.target.checked) next.add(c.id); else next.delete(c.id); return next; });
                  }} />
              <button
                className={`review-button ${c.reviewed ? "done" : ""}`}
                aria-label={t("검수 완료 {id}", { id: c.id })}
                aria-pressed={c.reviewed}
                title={c.reviewed ? t("검수 완료 취소") : t("검수 완료")}
                onClick={() => edit(c.id, { reviewed: !c.reviewed })}
              >
                <Check size={15} />
              </button>
              </div>
            </div>
          );})}
          </div>
        )}
      </div>
      {boundary && boundary.project.captions === project.captions && boundary.file === reviewFile &&
        <UtteranceDialog {...boundary} project={project} onClose={() => setBoundary(null)} onApply={(change, next) => {
          try {
            const result = change(project);
            if (!run(p => p === project ? result : change(p))) return;
            const target = next ?? boundary.caption;
            setSelected(target.id); setRowReveal({ id: target.id });
            setBoundary(next ? { ...boundary, caption: next, project: result } : null);
          } catch (error) { onError(t((error as Error).message)); }
        }} onNavigate={caption => {
          setSelected(caption.id); setRowReveal({ id: caption.id }); setBoundary({ ...boundary, caption });
        }} captions={visible}/>}
      {context && menuCaption && <ContextMenu anchor={context.anchor} title={menuCaption.text} label="자막 편집 작업" onClose={() => setContext(null)}>
        <CaptionEditActions previous={!!sorted[menuIndex - 1] && visible.includes(sorted[menuIndex - 1]!)} next={!!sorted[menuIndex + 1] && visible.includes(sorted[menuIndex + 1]!)} checked={checkedIds.size}
          onAction={action => openChange(action, context.id)} />
      </ContextMenu>}
      {changeDialog && changeDialog.project.id === project.id && (changeDialog.action === "splitCursor" || changeDialog.action === "splitTime" ?
        <CaptionSplitDialog caption={changeDialog.captions[0]!} mode={changeDialog.action === "splitCursor" ? "cursor" : "time"} cursor={changeDialog.cursor} time={time}
          onClose={() => setChangeDialog(null)} onApply={plan => {
            if (run(previous => { if (previous.id !== changeDialog.project.id) throw new Error("자막이 변경되었습니다. 편집 창을 다시 열어주세요."); return applyCaptionSplit(previous, plan); })) {
              setChangeDialog(null); setSelected(plan.source.id); setRowReveal({ id: plan.source.id }); setChecked(new Set());
            }
          }} /> :
        <CaptionMergeDialog project={changeDialog.project} captions={changeDialog.captions} onClose={() => setChangeDialog(null)} onApply={plan => {
          if (run(previous => { if (previous.id !== changeDialog.project.id) throw new Error("자막이 변경되었습니다. 편집 창을 다시 열어주세요."); return applyCaptionMerge(previous, plan); })) {
            setChangeDialog(null); setSelected(plan.result.id); setRowReveal({ id: plan.result.id }); setChecked(new Set());
          }
        }} />)}
      {styleCaption && (
        <CaptionStyleDialog
          key={`${project.id}-${styleCaption.id}`}
          title={t("선택 자막 스타일")}
          description={t("이 자막 한 개에만 적용됩니다. 별도로 바꾸지 않은 항목은 인물의 기본 스타일을 따릅니다.")}
          value={styleCaption.style}
          inherited={resolveCaptionStyle(undefined, styleSpeaker)}
          inheritedOutlineColor={styleSpeaker?.subtitleStyle?.outlineColor}
          name={styleSpeaker?.name ?? t("미배정")}
          nameColor={styleSpeaker?.color ?? "#ffffff"}
          text={styleCaption.text}
          resetLabel={t("인물 스타일로 되돌리기")}
          onApply={(style) => edit(styleCaption.id, { style })}
          onClose={() => setStyleCaptionId(null)}
        />
      )}
    </section>
  );
}
