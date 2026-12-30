import { SpeechToolRunner, ReviewRunner, JOBS, INVALID, type PreparationState } from "../speechToolRunner";
export { SpeechToolRunner, ReviewRunner } from "../speechToolRunner";
import { eligibleVoiceLines, suggestVoiceReference } from "../voiceReferences";
import { OverlapComparison, OverlapNavigator, toggleAudition } from "./OverlapReview";
import { activityPair, candidateRows, chooseFresh, firstOverlap, markOverlap, nextOverlap, overlapQueue, recoveryWindow, type OverlapReviewStep, type ReviewStatus } from "../overlapReview";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { request, uploadMedia, type MediaInfo } from "../api";
import { formatTime, type Caption, type Project } from "../domain";
import { assertProjectMedia, sameMediaIdentity } from "../mediaIdentity";
import type { MediaSource } from "../mediaSource";
import { useI18n } from "../i18n";
import { parseVocabularyText } from "../vocabulary";
import { enrollVoiceReference, makeSpeechToolSnapshot, parseOverlapResult, parseVoiceMatchResult,
  voiceMatchRequest, voiceReferenceIssue, type OverlapResult, type OverlapSelection,
  type Separator, type SpeechToolJob, type SpeechToolKind, type SpeechToolSnapshot, type VoiceMatchResult } from "../speechTools";
import { Dialog } from "./Dialog";
import "./speech-tools.css";

const SEPARATOR_KEY = "voicesubsep-overlap-separator";
function savedSeparator(): Separator | null {
  try {
    const value=localStorage.getItem(SEPARATOR_KEY);
    return value==="mossformer2" || value==="sepformer" ? value : null;
  } catch { return null; }
}

const CHANGED = "설정이나 원본이 바뀌어 이전 결과를 지웠습니다. 다시 실행하세요.";
type RuntimeStatus = { runtimeAvailable: boolean; ready: boolean; issue: string | null };
type ToolsStatus = { voice: RuntimeStatus; overlap: RuntimeStatus; mossformer2?: RuntimeStatus };
type Preview = { url: string; start: number; end: number; purpose: "reference" | "target"; captionId: string };
type VoiceView = { snapshot: SpeechToolSnapshot; result: VoiceMatchResult; captionId: string };
type OverlapView = { snapshot: SpeechToolSnapshot; result: OverlapResult };

/** Native played ranges exclude a seek directly to the end of the preview. */
export function heardWholePreview(element: Pick<HTMLAudioElement, "duration" | "played">): boolean {
  if (!Number.isFinite(element.duration) || element.duration <= 0 || !element.played.length) return false;
  let covered = 0;
  for (let index = 0; index < element.played.length; index++) {
    if (element.played.start(index) > covered + .15) return false;
    covered = Math.max(covered, element.played.end(index));
  }
  return covered >= element.duration - .15;
}

function initialRange(project: Project, captionId: string | null) {
  const caption = project.captions.find(c => c.id === captionId);
  const start = Math.min(caption?.start ?? 0, Math.max(0, project.duration - 2));
  return { start, end: Math.min(project.duration, Math.max(start + 2, Math.min(start + 20, caption?.end ?? start + 5))) };
}
function parsePreview(job: SpeechToolJob, snapshot: SpeechToolSnapshot, start: number, end: number): string {
  if (!job.result || typeof job.result !== "object") throw new Error(INVALID);
  const row = job.result as Record<string, unknown>;
  if (row.originalUrl !== `${JOBS}/${job.id}/audio/original.wav` || row.mediaId !== snapshot.mediaId || row.audioTrack !== snapshot.audioTrack
    || !row.sourceIdentity || typeof row.sourceIdentity !== "object" || !sameMediaIdentity(row.sourceIdentity as SpeechToolSnapshot["sourceIdentity"], snapshot.sourceIdentity)
    || typeof row.start !== "number" || typeof row.end !== "number" || !Number.isFinite(row.start) || !Number.isFinite(row.end)
    || Math.abs(row.start - start) > .000126 || Math.abs(row.end - end) > .000126) throw new Error(INVALID);
  return row.originalUrl as string;
}

export function SpeechToolsDialog({ project, session, file, selectedCaptionId, initialTab = "voice", onClose, onUpdate, onApplyVoice, onApplyOverlap }: {
  project: Project; session: number; file: MediaSource | null; selectedCaptionId: string | null; onClose: () => void;
  initialTab?: "voice" | "overlap";
  onUpdate: (change: (project: Project) => Project) => void;
  onApplyVoice: (snapshot: SpeechToolSnapshot, result: VoiceMatchResult, captionId: string) => void;
  onApplyOverlap: (snapshot: SpeechToolSnapshot, result: OverlapResult, selected: OverlapSelection[], review?:OverlapReviewStep) => void;
}) {
  const { t } = useI18n(), tabId = useId();
  const [tab, setTab] = useState<"voice" | "overlap">(initialTab);
  const queue=useMemo(()=>overlapQueue(project),[project]);
  const [index,setIndex]=useState(()=>queue ? firstOverlap(queue) : -1);
  const current=queue?.ranges[index];
  const [autoNext,setAutoNext]=useState(false);
  const [preparation, setPreparation] = useState<{index:number; state:PreparationState} | null>(null);
  const [findingVoice, setFindingVoice]=useState(false);
  const [compareVoices,setCompareVoices]=useState(true);
  const originalRef = useRef<HTMLAudioElement>(null);
  const [original,setOriginal]=useState<string|null>(null);
  const [available,setAvailable]=useState<string[]>([]);
  const pendingNext=useRef<{index:number; start:number; track:number; session:number; file:MediaSource|null}|null>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const [media, setMedia] = useState<MediaInfo | null>(null), [mediaBusy, setMediaBusy] = useState(false);
  const [track, setTrack] = useState(queue?.audioTrack ?? 0), [status, setStatus] = useState<ToolsStatus | null>(null);
  const [referenceId, setReferenceId] = useState(selectedCaptionId ?? ""), [targetId, setTargetId] = useState(selectedCaptionId ?? "");
  const [referenceConfirmed, setReferenceConfirmed] = useState(false), [targetConfirmed, setTargetConfirmed] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null), [heard, setHeard] = useState<"reference" | "target" | null>(null);
  const [manualRange, setRange] = useState(() => initialRange(project, selectedCaptionId));
  const windowRange=current ? recoveryWindow(current,project.duration) : manualRange;
  const range=windowRange ?? manualRange;
  const savedVocabularyText = (project.vocabulary ?? []).join("\n");
  const [preference,setPreference]=useState<Separator|null>(savedSeparator);
  const separator:Separator=status?.mossformer2?.runtimeAvailable &&
    (preference==="mossformer2" || (!preference && !status.overlap.ready && status.mossformer2.ready))
    ? "mossformer2" : "sepformer";
  function chooseSeparator(value:string) {
    const next=value==="mossformer2" ? "mossformer2" : "sepformer";
    clear(true);
    setPreference(next);
    try { localStorage.setItem(SEPARATOR_KEY,next); } catch { /* Keep the in-memory choice. */ }
  }
  const [whisperModel, setWhisperModel] = useState("small"), [language, setLanguage] = useState("ko"), [vocabulary, setVocabulary] = useState(savedVocabularyText);
  const [preparedWhisper, setPreparedWhisper] = useState<string | null>(null);
  const [job, setJob] = useState<SpeechToolJob | null>(null), [starting, setStarting] = useState(false);
  const [voiceView, setVoiceView] = useState<VoiceView | null>(null), [overlapView, setOverlapView] = useState<OverlapView | null>(null);
  const [choices, setChoices] = useState<Record<string, OverlapSelection>>({}), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [runner] = useState(() => new ReviewRunner()), [previewRunner] = useState(() => new SpeechToolRunner());
  const alive = useRef(true), loadGeneration = useRef(0);
  const operationGeneration = useRef(0);
  const context = useRef({ project, session, file }); context.current = { project, session, file };
  const audio = useRef<HTMLAudioElement>(null), playbackStarted = useRef(false);
  const busy = starting || job?.status === "queued" || job?.status === "running";
  const {references:eligibleReferences,targets:eligibleTargets} = useMemo(()=>eligibleVoiceLines(project),[project]);
  const reference = eligibleReferences.find(caption => caption.id === referenceId), target = eligibleTargets.find(caption => caption.id === targetId);
  const enrolled = project.voiceReferences ?? [];
  const validReferences = useMemo(() => enrolled.filter(ref => voiceReferenceIssue(project, ref, track) === null),[project,track]);
  const eligibleVoices=validReferences.filter(r=>r.end<=range.start || r.start>=range.end);
  const hasVoices=!!status?.voice.ready && new Set(eligibleVoices.map(r=>r.speakerId)).size>=2;
  const matchTrack=!current || queue?.audioTrack==null || queue.audioTrack===track;
  const suggestedLine=useMemo(()=>current && windowRange && matchTrack && !queue?.legacy
    ? suggestVoiceReference(eligibleReferences,eligibleVoices.map(r=>r.speakerId),current.speakerIds,range)
    : undefined,[current,matchTrack,queue,eligibleReferences,validReferences,range.start,range.end]);
  const selectedRuntime=separator==="mossformer2" ? status?.mossformer2 : status?.overlap;
  const ready=!!selectedRuntime?.ready && (preparedWhisper===whisperModel || available.includes("whisper-"+whisperModel));
  const rows=useMemo(()=>overlapView ? candidateRows(project,overlapView.result,current,
    compareVoices && hasVoices ? eligibleVoices.map(r=>r.speakerId) : []) : [],
    [overlapView,project,current,validReferences,range.start,range.end,compareVoices,hasVoices]);
  const enoughSpeakers = new Set(validReferences.map(ref => ref.speakerId)).size >= 2;
  const selectedChoices = Object.values(choices);
  const finished=current?.status==="added" || current?.status==="checked";
  const rangeValid = !!windowRange && matchTrack && !finished && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0 && range.end <= project.duration && range.end - range.start >= 2-1e-9 && range.end - range.start <= 20+1e-9;
  const speakerName = (id: string) => project.speakers.find(speaker => speaker.id === id)?.name || t("이름 없는 인물");

  function clear(showNotice = false, keepPreparation = false) {
    const hadWork = busy || !!preview || !!voiceView || !!overlapView;
    operationGeneration.current++;
    runner.cancel(keepPreparation); setPreparation(null); previewRunner.cancel(); audio.current?.pause(); playbackStarted.current = false;
    setStarting(false); setJob(null); setPreview(null); setHeard(null); setReferenceConfirmed(false); setTargetConfirmed(false);
    setOriginal(null); setVoiceView(null); setOverlapView(null); setChoices({}); setError("");
    setNotice(showNotice && hadWork ? CHANGED : "");
  }
  function close() { operationGeneration.current++; runner.cancel(); previewRunner.cancel(); audio.current?.pause(); onClose(); }
  async function refreshStatus() {
    const generation = ++loadGeneration.current;
    try {
      const next = await request<ToolsStatus>("/api/speech-tools/status", { signal: AbortSignal.timeout(90_000) });
      if (alive.current && generation === loadGeneration.current) {
        if (!next || typeof next.voice?.runtimeAvailable !== "boolean" || typeof next.voice.ready !== "boolean"
          || typeof next.overlap?.runtimeAvailable !== "boolean" || typeof next.overlap.ready !== "boolean"
          || next.mossformer2 && (typeof next.mossformer2.runtimeAvailable!=="boolean" || typeof next.mossformer2.ready!=="boolean")) throw new Error(INVALID);
        setStatus(next);
      }
    } catch (failure) { if (alive.current && generation === loadGeneration.current) setError((failure as Error).message); }
  }
  useEffect(() => {
    alive.current = true; void refreshStatus();
    const signal = new AbortController();
    void request<unknown>("/api/speech-tools/retranscription-models", {signal:signal.signal})
      .then(values=>{if(!signal.signal.aborted && Array.isArray(values)) setAvailable(values.filter(v=>typeof v==="string"));})
      .catch(()=>{});
    return () => { signal.abort(); alive.current = false; loadGeneration.current++; operationGeneration.current++; runner.cancel(); previewRunner.cancel(); };
  }, [runner, previewRunner]);
  useLayoutEffect(() => {
    const pending = pendingNext.current;
    const advancing = !!pending && pending.session === session && pending.file === file && pending.track === track;
    clear(!advancing, advancing);
  }, [project, session, file]);
  // Reveal a completed comparison once. Let the reviewer scroll freely while
  // listening, assigning people or changing individual checkboxes.
  useLayoutEffect(()=>{
    if (!overlapView || !scroll.current) return;
    const panel=scroll.current;
    const result=panel.querySelector(".overlap-comparison")?.getBoundingClientRect();
    if (!result) return;
    if (document.activeElement===document.body) panel.closest<HTMLElement>('[role="dialog"]')?.focus({preventScroll:true});
    const box=panel.getBoundingClientRect();
    if (result.bottom>box.bottom || result.top<box.top) {
      panel.scrollTop+=Math.min(result.top-box.top, Math.max(0,result.bottom-box.bottom));
    }
  },[overlapView]);
  useEffect(()=>{
    const dialog=scroll.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog || tab!=="overlap" || busy) return;
    const handle = (event:KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey || event.metaKey
          || !(event.target instanceof HTMLElement) || event.target.isContentEditable
          || event.target.closest("textarea,select,input:not([type=checkbox])")) return;
      if (event.ctrlKey && event.key==="Enter") {
        const apply=dialog.querySelector<HTMLButtonElement>(".overlap-apply:enabled");
        if (!apply) return;
        event.preventDefault();
        event.stopPropagation();
        apply.click();
        return;
      }
      if (event.ctrlKey || !/^[012]$/u.test(event.key)) return;
      const player=dialog.querySelector<HTMLAudioElement>('audio[data-audition="'+event.key+'"]');
      const listen=event.key==="0" && dialog.querySelector<HTMLButtonElement>(".overlap-original button:enabled");
      if (!player && !listen) return;
      event.preventDefault();
      event.stopPropagation();
      if (player) toggleAudition(player);
      else if (listen) listen.click();
    };
    dialog.addEventListener("keydown",handle);
    return ()=>dialog.removeEventListener("keydown",handle);
  },[tab,busy]);
  useEffect(() => {
    let active = true;
    setMedia(null); setMediaBusy(!!file);
    if (file) void uploadMedia(file).then(info => {
      if (!active) return;
      assertProjectMedia(context.current.project, info);
      setMedia(info); setTrack(previous => info.audioTracks.some(item => item.index === previous) ? previous : info.audioTracks[0]?.index ?? 0);
    }).catch(failure => { if (active) setError((failure as Error).message); }).finally(() => { if (active) setMediaBusy(false); });
    return () => { active = false; };
  }, [file, session, project.id, project.mediaIdentity?.sha256, project.mediaIdentity?.bytes]);
  useEffect(() => { if (!reference) setReferenceId(eligibleReferences[0]?.id ?? ""); }, [reference, eligibleReferences]);
  useEffect(() => { if (!target) setTargetId(eligibleTargets[0]?.id ?? ""); }, [target, eligibleTargets]);
  useEffect(() => { setVocabulary(savedVocabularyText); }, [project.id, session, file, savedVocabularyText]);

  function snapshot(): SpeechToolSnapshot {
    if (!media || !file) throw new Error(t("원본 파일을 연결하면 선택한 트랙의 음성을 비교할 수 있습니다."));
    return makeSpeechToolSnapshot(project, session, media, track);
  }
  async function start(kind: SpeechToolKind, payload: Record<string, unknown>, complete: (job: SpeechToolJob) => void, owner: Pick<SpeechToolRunner, "start"> = runner) {
    const generation = ++operationGeneration.current;
    setStarting(true); setError(""); setNotice("");
    // A start intentionally leaves a previous completed preview's listen confirmation
    // in memory; controls/source changes clear it through clear().
    try { await owner.start(kind, payload, setJob, complete, failure => { setStarting(false); setJob(null); setError(failure.message); }); }
    finally { if (alive.current && generation === operationGeneration.current) setStarting(false); }
  }
  function listen(caption: Caption, purpose: Preview["purpose"]) {
    try {
      clear(); const bound = snapshot();
      void start("voice-preview", { mediaId: bound.mediaId, sourceIdentity: bound.sourceIdentity, audioTrack: track, start: caption.start, end: caption.end }, completed => {
        const url = parsePreview(completed, bound, caption.start, caption.end);
        setPreview({ url, start: caption.start, end: caption.end, purpose, captionId: caption.id });
      }, previewRunner);
    } catch (failure) { setError((failure as Error).message); }
  }
  function prepare(kind: "prepare-voice" | "prepare-overlap") {
    try {
      if (kind === "prepare-overlap") parseVocabularyText(vocabulary);
      clear(); const requestedModel = whisperModel;
      void start(kind, kind === "prepare-overlap" ? { whisperModel: requestedModel, separator } : {}, () => {
        if (kind === "prepare-overlap") setPreparedWhisper(requestedModel);
        void refreshStatus();
      });
    } catch (failure) { setError((failure as Error).message); }
  }
  function findVoice() {
    if (!suggestedLine || busy) return;
    clear();
    setFindingVoice(true);
    setReferenceId(suggestedLine.id);
    setTab("voice");
    scroll.current?.scrollTo(0,0);
  }
  function enroll() {
    try {
      if (!reference || heard !== "reference" || !referenceConfirmed || preview?.captionId !== reference.id) throw new Error(t("선택한 트랙의 구간을 먼저 끝까지 들으세요."));
      const selected = reference.id, selectedTrack = track;
      onUpdate(previous => {
        if (previous !== project) throw new Error(t(CHANGED));
        return enrollVoiceReference(previous, selected, selectedTrack);
      });
      if (findingVoice && current && reference.speakerId) {
        clear();
        const ids=[...eligibleVoices.map(r=>r.speakerId)];
        if (reference.end<=range.start || reference.start>=range.end) ids.push(reference.speakerId);
        const next=suggestVoiceReference(eligibleReferences,ids,current.speakerIds,range);
        if (next) setReferenceId(next.id);
        else {setFindingVoice(false);setTab("overlap");}
        scroll.current?.scrollTo(0,0);
      }
    } catch (failure) { setError((failure as Error).message); }
  }
  function compare() {
    try {
      if (!target || heard !== "target" || preview?.captionId !== target.id) throw new Error(t("선택한 트랙의 구간을 먼저 끝까지 들으세요."));
      const bound = snapshot(), input = voiceMatchRequest(project, track, target.id, targetConfirmed), captionId = target.id;
      setVoiceView(null);
      void start("voice-match", { mediaId: bound.mediaId, sourceIdentity: bound.sourceIdentity, audioTrack: track, ...input }, completed => {
        const result = parseVoiceMatchResult(completed.result);
        if (result.mediaId !== bound.mediaId || result.audioTrack !== bound.audioTrack || !sameMediaIdentity(result.sourceIdentity, bound.sourceIdentity)
          || result.candidates.length !== 1 || result.candidates[0]?.captionId !== captionId) throw new Error(INVALID);
        setVoiceView({ snapshot: bound, result, captionId });
      });
    } catch (failure) { setError((failure as Error).message); }
  }
  function move(next:number) {
    pendingNext.current=null;
    clear();
    if (next<0 && windowRange) setRange(windowRange);
    setIndex(next);
    if (next>=0 && queue?.audioTrack!=null && media?.audioTracks.some(t=>t.index===queue.audioTrack))
      setTrack(queue.audioTrack);
    scroll.current?.scrollTo(0,0);
  }

  function listenOverlap() {
    try {
      if (!current || !matchTrack) return;
      if (overlapView && originalRef.current) {
        const player=originalRef.current;
        player.currentTime=0;
        void player.play().catch(()=>{ if (player===originalRef.current) player.focus(); });
        return;
      }
      const bound=snapshot();
      const start=Math.max(0, current.start-.35);
      const end=Math.min(project.duration,current.end+.35,start+20);
      if (end-start<.25) return;
      clear();
      void startPreview(bound,start,end);
    } catch (failure) { setError((failure as Error).message); }
  }
  function startPreview(bound:SpeechToolSnapshot, from:number, to:number) {
    return start("voice-preview",{mediaId:bound.mediaId,sourceIdentity:bound.sourceIdentity,audioTrack:track,start:from,end:to},
      completed=>setOriginal(parsePreview(completed,bound,from,to)),previewRunner);
  }

  function finish(status:ReviewStatus | undefined) {
    if (!queue || !current || busy || (status && finished)) return;
    try {
      if (status==="added") {
        if (!overlapView || !selectedChoices.length) return;
        onApplyOverlap(overlapView.snapshot,overlapView.result,selectedChoices,{queue,index});
      } else {
        onUpdate(previous=>{
          if (previous!==project) throw new Error(CHANGED);
          return markOverlap(previous,queue,index,status);
        });
      }
      const next=status ? nextOverlap(queue,index,autoNext) : -1;
      clear(false, autoNext && next>=0 && ready && matchTrack);
      const target=next<0 && status ? nextOverlap(queue,index,false) : next;
      if (target>=0) {
        setIndex(target);
        if (autoNext && ready && matchTrack && next>=0 && recoveryWindow(queue.ranges[next],project.duration)) {
          pendingNext.current={index:next,start:queue.ranges[next].start,track,session,file};
        }
      }
      scroll.current?.scrollTo(0,0);
    } catch(failure) { setError((failure as Error).message); }
  }

  // Start only after the confirmed edit has produced a fresh project snapshot.
  useEffect(()=>{
    const pending=pendingNext.current;
    if (!pending || busy) return;
    pendingNext.current=null;
    if (tab==="overlap" && pending.index===index && pending.session===session && pending.file===file && pending.track===track
      && current?.start===pending.start && !current.status && autoNext && ready && rangeValid && media) recover();
    else runner.cancelPreparation();
  },[project, index, session, file, track, busy, tab]);

  function recoveryRequest(selectedRange: {start:number; end:number}) {
    const bound = snapshot();
    const eligible = validReferences.filter(r=>r.end<=selectedRange.start || r.start>=selectedRange.end);
    const references = compareVoices && status?.voice.ready && new Set(eligible.map(r=>r.speakerId)).size>=2
      ? eligible.map(({id,speakerId,start,end})=>({id,speakerId,start,end})) : [];
    const payload = { mediaId: bound.mediaId, sourceIdentity: bound.sourceIdentity, audioTrack: track,
      ...selectedRange, separator, whisperModel, language, vocabulary: parseVocabularyText(vocabulary),
      ...(references.length ? {references} : {}) };
    return {bound, payload, references};
  }

  // Processing the next audio window does not select or append any captions.
  // Only finish() can transfer ownership to the next project snapshot.
  useEffect(() => {
    if (!autoNext || !overlapView || !current || !queue || finished || !matchTrack || !ready ||
        overlapView.snapshot.project !== project || overlapView.snapshot.session !== session) return;
    const next = nextOverlap(queue, index, true);
    if (next < 0) return;
    const window = recoveryWindow(queue.ranges[next], project.duration);
    if (!window) return;
    const notify = (state:PreparationState) => setPreparation({index:next, state});
    try {
      const {payload} = recoveryRequest(window);
      notify("loading");
      void runner.prepare(payload, notify);
    } catch {
      runner.cancelPreparation();
      notify("failed");
    }
  }, [autoNext, overlapView, ready]);

  function recover() {
    try {
      if (!rangeValid) throw new Error(t("원본 시간 기준 2~20초를 선택하세요."));
      const selectedRange = { ...range };
      const {bound, payload, references} = recoveryRequest(selectedRange);
      setPreparation(null);
      setOriginal(null); previewRunner.cancel();
      setOverlapView(null); setChoices({});
      void start("overlap-recovery", payload, completed => {
        const result = parseOverlapResult(completed.result,separator);
        if (result.mediaId !== bound.mediaId || result.audioTrack !== bound.audioTrack || !sameMediaIdentity(result.sourceIdentity, bound.sourceIdentity)
          || Math.abs(result.start - selectedRange.start) > .000126 || Math.abs(result.end - selectedRange.end) > .000126
          || result.originalUrl !== `${JOBS}/${completed.id}/audio/original.wav`) throw new Error(INVALID);
        setOverlapView({ snapshot: bound, result });
        if (current) setChoices(chooseFresh(candidateRows(project,result,current,references.map(r=>r.speakerId))));
      });
    } catch (failure) { setError((failure as Error).message); }
  }
  const candidate = voiceView?.result.candidates[0], ranked = candidate?.scores.slice().sort((a, b) => b.similarity - a.similarity) ?? [];
  const enrolledSpeakerIds = new Set(validReferences.map(ref => ref.speakerId));
  const canApplyVoice = !!voiceView && voiceView.snapshot.project === project && voiceView.snapshot.session === session && candidate?.reason === "candidate"
    && !!candidate.recommendedSpeakerId && ranked.length >= 2 && ranked.length === enrolledSpeakerIds.size
    && ranked.every(score => enrolledSpeakerIds.has(score.speakerId)) && ranked[0]!.speakerId === candidate.recommendedSpeakerId
    && ranked[0]!.similarity >= .75 && ranked[0]!.similarity - ranked[1]!.similarity >= .15;
  const currentStatus = tab==="voice" ? status?.voice : selectedRuntime;
  return <Dialog title={t("음성 보완 도구")} onClose={close}>
    <div className="speech-tools">
      <div className="speech-tools-tabs" role="tablist" aria-label={t("음성 보완 방식")}>
        <button role="tab" id={`${tabId}-voice-tab`} aria-controls={`${tabId}-voice`} aria-selected={tab === "voice"} onClick={() => { if (tab !== "voice") { clear(true); setTab("voice"); } }}>{t("확인한 목소리")}</button>
        <button role="tab" id={`${tabId}-overlap-tab`} aria-controls={`${tabId}-overlap`} aria-selected={tab === "overlap"} onClick={() => { if (tab !== "overlap") { clear(true); setFindingVoice(false); setTab("overlap"); } }}>{t("겹침 복원 실험")}</button>
      </div>
      <div className="speech-tools-scroll" ref={scroll}>
        <div className="speech-tools-common">
          <label>{t("오디오 트랙")}<select value={track} disabled={!media || mediaBusy || busy} onChange={event => { clear(true); setTrack(Number(event.target.value)); }}>
            {media?.audioTracks.map(item => <option key={item.index} value={item.index}>{item.label}</option>)}
            {!media && <option value={track}>—</option>}
          </select></label>
          <p className="muted" role="status">{mediaBusy ? t("원본과 오디오 트랙 확인 중") : !status ? t("실행환경 확인 중") : t((tab==="voice" ? currentStatus?.ready : ready) ? "모델 준비 완료" : "모델 준비 필요")}{" · CPU"}</p>
        </div>
        {!file && <p className="info-box">{t("원본 파일을 연결하면 선택한 트랙의 음성을 비교할 수 있습니다.")}</p>}
        {currentStatus?.issue && <p className="info-box">{t(currentStatus.issue)}</p>}
        {(error || notice) && <p className={error ? "error-box" : "info-box"} role={error ? "alert" : "status"}>{t(error || notice)}</p>}
        {busy && <div className="speech-tools-progress" role="status"><span>{job ? t(job.stage) : t("검토 결과 준비 중")}</span>
          <progress aria-label={t("검토 결과 준비 중")} max={1} value={job?.progress ?? 0}/>
          <button onClick={() => clear()}>{t("작업 취소")}</button>
        </div>}
        {tab === "voice" ? <section role="tabpanel" id={`${tabId}-voice`} aria-labelledby={`${tabId}-voice-tab`}>
          <p className="dialog-intro">{t("배정·검수 완료된 단독 발화 3~15초를 기준으로 등록합니다.")}</p>
          {findingVoice && <p className="info-box">{t("겹침에 나온 인물의 기준 자막을 골랐습니다. 원음을 확인해 등록하면 다음 인물로 이동합니다.")}</p>}
          <button disabled={busy || !status?.voice.runtimeAvailable} onClick={() => prepare("prepare-voice")}>{t("음성 비교 모델 준비")}</button>
          <div className="speech-tools-grid">
            <section className="speech-tools-card">
              <h3>{t("등록한 기준 음성")}</h3>
              <label>{t("기준 자막")}<select value={reference?.id ?? ""} disabled={busy || !eligibleReferences.length} onChange={event => { clear(true); setReferenceId(event.target.value); }}>
                {!eligibleReferences.length && <option value="">{t("등록 가능한 기준 자막이 없습니다.")}</option>}
                {eligibleReferences.map(caption => <option key={caption.id} value={caption.id}>{speakerName(caption.speakerId!)} · {formatTime(caption.start)} · {caption.text.slice(0, 90)}</option>)}
              </select></label>
              {reference && <p className="speech-tools-caption">{formatTime(reference.start)}–{formatTime(reference.end)} · {reference.text}</p>}
              <button disabled={busy || !media || !reference} onClick={() => reference && listen(reference, "reference")}>{t("선택한 트랙 듣기")}</button>
              <label className="speech-tools-check"><input type="checkbox" checked={referenceConfirmed} disabled={busy || heard !== "reference" || preview?.captionId !== reference?.id}
                onChange={event => setReferenceConfirmed(event.target.checked)}/>{t("선택한 트랙을 끝까지 듣고 이 인물의 단독 목소리임을 확인했습니다.")}</label>
              <button disabled={busy || !media || !reference || !referenceConfirmed || heard !== "reference"} onClick={enroll}>{t("기준 음성 등록")}</button>
              {!!enrolled.length && <ul className="speech-tools-reference-list">{enrolled.map(ref => <li key={ref.id}><div><strong>{speakerName(ref.speakerId)}</strong> · {formatTime(ref.start)}–{formatTime(ref.end)} · #{ref.audioTrack}
                {voiceReferenceIssue(project, ref, track) && <p className="muted">{t(voiceReferenceIssue(project, ref, track)!)}</p>}</div>
                <button aria-label={`${t("기준 음성 삭제")} · ${speakerName(ref.speakerId)} · ${formatTime(ref.start)}`} onClick={() => onUpdate(previous => ({ ...previous, voiceReferences: previous.voiceReferences?.filter(item => item.id !== ref.id) }))}>{t("삭제")}</button>
              </li>)}</ul>}
              {!enoughSpeakers && <p className="muted">{t("다른 인물의 기준 음성을 2명 이상 등록하세요.")}</p>}
            </section>
            <section className="speech-tools-card">
              <h3>{t("미배정 비교 자막")}</h3>
              <label>{t("미배정 비교 자막")}<select value={target?.id ?? ""} disabled={busy || !eligibleTargets.length} onChange={event => { clear(true); setTargetId(event.target.value); }}>
                {!eligibleTargets.length && <option value="">{t("비교할 미배정 자막이 없습니다.")}</option>}
                {eligibleTargets.map(caption => <option key={caption.id} value={caption.id}>{formatTime(caption.start)} · {caption.text.slice(0, 100)}</option>)}
              </select></label>
              {target && <p className="speech-tools-caption">{formatTime(target.start)}–{formatTime(target.end)} · {target.text}</p>}
              <p className="muted">{t("단독 발화가 1.5초보다 짧거나 겹침·시간 불확실·수동 수정된 자막은 비교 적용하지 않습니다.")}</p>
              <button disabled={busy || !media || !target} onClick={() => target && listen(target, "target")}>{t("선택한 트랙 듣기")}</button>
              <label className="speech-tools-check"><input type="checkbox" checked={targetConfirmed} disabled={busy || heard !== "target" || preview?.captionId !== target?.id}
                onChange={event => setTargetConfirmed(event.target.checked)}/>{t("이 구간을 끝까지 들었고 한 사람만 말하는 것을 확인했습니다.")}</label>
              <button disabled={busy || !media || !target || !targetConfirmed || heard !== "target" || !enoughSpeakers || !status?.voice.ready} onClick={compare}>{t("목소리로 후보 비교")}</button>
            </section>
          </div>
          {preview && <div className="speech-tools-preview"><strong>{t("선택 트랙 원음")} · #{track} · {formatTime(preview.start)}–{formatTime(preview.end)}</strong>
            <audio key={preview.url} ref={audio} src={preview.url} controls preload="metadata" aria-label={t("선택 트랙 원음")}
              onPlay={() => { playbackStarted.current = true; }} onEnded={event => { if (playbackStarted.current && heardWholePreview(event.currentTarget)) setHeard(preview.purpose); }}/>
            <p className="muted">{t("원음 전체를 들은 뒤 인물 확인을 선택할 수 있습니다.")}</p>
          </div>}
          <p className="muted">{t("코사인 유사도는 확률이 아닙니다. 0.75 이상·다음 후보와 0.15 이상 차이를 검토 기준으로 사용하며 실제 자료에 보정되지 않았습니다.")}</p>
          {voiceView && <section className="speech-tools-card speech-tools-result" aria-label={t("음성 비교 결과")}>
            <h3>{t("음성 비교 결과")}</h3>
            {!!ranked.length && <table className="speech-tools-scores"><thead><tr><th>{t("인물")}</th><th>{t("코사인 유사도")}</th></tr></thead><tbody>{ranked.map(score => <tr key={score.speakerId}><td>{speakerName(score.speakerId)}</td><td>{score.similarity.toFixed(3)}</td></tr>)}</tbody></table>}
            {ranked.length >= 2 && <p>{t("다음 후보와 차이")}: {(ranked[0]!.similarity - ranked[1]!.similarity).toFixed(3)}</p>}
            {!canApplyVoice && <p>{t("음향 조건을 만족한 후보가 없습니다. 원음을 확인해 직접 배정하세요.")}</p>}
            <p className="muted">{t("화자만 수동 배정하며 원문·시간을 유지합니다. 실행 취소할 수 있습니다.")}</p>
            <button className="primary" disabled={busy || !canApplyVoice} onClick={() => {
              try { onApplyVoice(voiceView.snapshot, voiceView.result, voiceView.captionId); } catch (failure) { setError((failure as Error).message); }
            }}>{t("선택 자막에 후보 적용")}</button>
          </section>}
        </section> : <section role="tabpanel" id={`${tabId}-overlap`} aria-labelledby={`${tabId}-overlap-tab`}>
          {queue && <OverlapNavigator project={project} queue={queue} index={index} busy={busy} track={track}
            move={move} listen={listenOverlap} canListen={!!media && project.duration>=.25} preview={original} finish={finish}/>}
          {!finished && <>
          {!current && <p className="dialog-intro">{t("혼합된 두 목소리를 CPU에서 분리해 다시 전사하는 실험입니다. 잔향·누출·잘못된 단어가 생길 수 있으므로 각 음성을 듣고 선택하세요.")}</p>}
          {!windowRange && current && current.speakerIds.length<=2 && <p className="info-box">{t("원본 시간 기준 2~20초를 선택하세요.")}</p>}
          <div className="overlap-model-row">
            <label>{t("두 목소리 분리")}
              <select className="overlap-model" value={separator} disabled={busy}
                onChange={event=>chooseSeparator(event.target.value)}>
                <option value="sepformer">SepFormer · 8 kHz</option>
                <option value="mossformer2" disabled={!status?.mossformer2?.runtimeAvailable}>MossFormer2 · 16 kHz</option>
              </select>
            </label>
            <small className="muted">{separator==="mossformer2" ? t("모델 약 670MB · CPU에서 처리 시간이 길어질 수 있습니다.")
              : !status?.mossformer2?.runtimeAvailable && status ? t("MossFormer2 실행환경이 필요합니다. 음성 보완 도구가 포함된 버전을 사용하세요.")
              : t("두 음성은 로컬 Whisper로 다시 인식합니다.")}</small>
          </div>
          <details key={current ? "guided":"manual"} open={!current} className="overlap-settings">
            <summary>{t("복원 설정")} · Whisper {whisperModel} · {language} {current && windowRange && " · "+formatTime(range.start)+"–"+formatTime(range.end)}</summary>
          <div className="speech-tools-fields">
            <label>{t("복원 시작 (초)")}<input disabled={!!current || busy} type="number" min={0} max={project.duration} step={.01} value={Number.isFinite(range.start) ? range.start : ""} onChange={event => { clear(true); setRange(previous => ({ ...previous, start: event.target.valueAsNumber })); }}/></label>
            <label>{t("복원 끝 (초)")}<input disabled={!!current || busy} type="number" min={0} max={project.duration} step={.01} value={Number.isFinite(range.end) ? range.end : ""} onChange={event => { clear(true); setRange(previous => ({ ...previous, end: event.target.valueAsNumber })); }}/></label>
            <label>{t("복원 전사 모델")}<select disabled={busy} value={whisperModel} onChange={event => { clear(true); setWhisperModel(event.target.value); }}>{["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"].map(model => <option key={model} value={model}>{model === "large-v3-turbo" ? "turbo" : model}</option>)}</select></label>
            <label>{t("복원 언어")}<select disabled={busy} value={language} onChange={event => { clear(true); setLanguage(event.target.value); }}><option value="auto">{t("자동 감지")}</option><option value="ko">한국어</option><option value="en">English</option><option value="ja">日本語</option><option value="zh">中文</option><option value="es">Español</option></select></label>
          </div>
          <p className="muted">{t("원본 시간 기준 2~20초를 선택하세요.")}</p>
          <label>{t("복원 어휘 힌트")}<textarea disabled={busy} rows={2} maxLength={2000} value={vocabulary} onChange={event => { clear(true); setVocabulary(event.target.value); }}/></label>
          <p className="muted">{t("최대 50개 · 용어당 50자 · 전체 2,000자. 인식 결과의 정확한 표기를 보장하지 않습니다.")}</p>
          {vocabulary !== savedVocabularyText && <p className="info-box">{t("이 어휘 변경은 이번 복원에만 사용하며 프로젝트 사전에는 저장하지 않습니다.")}</p>}
          </details>
          <div className="overlap-nav-row">
            {hasVoices ? <label className="speech-tools-check"><input type="checkbox" checked={compareVoices} disabled={busy}
              onChange={e=>{clear(true);setCompareVoices(e.target.checked);}}/>{t("확인한 목소리로 인물 추천")}</label>
              : <small className="muted">{t("두 인물의 기준 목소리를 등록하면 분리한 음성과 비교할 수 있습니다.")}</small>}
            {suggestedLine && !overlapView && <button className="overlap-find-voice" disabled={busy || !media}
              onClick={findVoice}>{t("기준 목소리 찾기")} · {speakerName(suggestedLine.speakerId!)}</button>}
            {!hasVoices && !suggestedLine && enoughSpeakers && !status?.voice.ready &&
            <button disabled={busy || !status?.voice.runtimeAvailable} onClick={()=>prepare("prepare-voice")}>{t("음성 비교 모델 준비")}</button>}
            {current && !queue?.legacy && <label className="speech-tools-check">
              <input className="overlap-auto-next" type="checkbox" checked={autoNext}
                onChange={e=>{
                  if (!e.target.checked) { runner.cancelPreparation(); setPreparation(null); }
                  setAutoNext(e.target.checked);
                }}/>{t("다음 2인 구간 미리 분석 (0.25초 이상)")}</label>}
            {overlapView && preparation && <small data-state={preparation.state} className="overlap-preparation muted" role="status">
              {preparation.state==="failed" ? t("다음 구간을 준비하지 못했습니다.") :
                preparation.state==="ready" ? t("{number}번 구간 준비 완료",{number:preparation.index+1}) :
                  t("{number}번 구간 미리 분석 중",{number:preparation.index+1})}
            </small>}
          </div>
          <div className="speech-tools-actions">
            {(!ready || !current) && <button disabled={busy || !selectedRuntime?.runtimeAvailable} onClick={() => prepare("prepare-overlap")}>{t("겹침·전사 모델 준비")}</button>}
            {(!overlapView || !current) && <button className="primary overlap-recover" disabled={busy || !media || !rangeValid || !ready} onClick={recover}>{t("선택 구간 겹침 복원")}</button>}
          </div>
          {overlapView && <OverlapComparison detected={current?.speakerIds} timing={activityPair(overlapView.result,current)} key={overlapView.result.originalUrl} originalRef={originalRef} project={project} result={overlapView.result} rows={rows} choices={choices} setChoices={setChoices}/>}
          </>}
        </section>}
      </div>
      <div className="dialog-actions overlap-footer">
        {tab==="overlap" && current && !finished && <>
          <button disabled={busy || !!current.status} onClick={()=>finish("deferred")}>{t("보류 후 다음")}</button>
          <button className="overlap-check" disabled={busy || finished || !matchTrack}
            onClick={()=>finish("checked")}>{t("추가 없이 확인 후 다음")}</button>
        </>}
        {overlapView && <button className="primary overlap-apply" aria-keyshortcuts="Control+Enter" disabled={busy || !selectedChoices.length} onClick={()=>{
          if (current) {finish("added");return;}
          try {onApplyOverlap(overlapView.snapshot,overlapView.result,selectedChoices);}
          catch(failure){setError((failure as Error).message);}
        }}>{current ? t("선택 {count}개 추가 후 다음",{count:selectedChoices.length}) : t("선택한 복원 자막 {count}개 추가",{count:selectedChoices.length})}</button>}
        <button onClick={close}>{current && tab==="overlap" ? t("닫기") : t("결과를 적용하지 않고 닫기")}</button>
      </div>
    </div>
  </Dialog>;
}
