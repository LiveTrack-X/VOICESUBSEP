import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { version } from "../package.json";
import {
  FilePlus2,
  FolderOpen,
  Save,
  Download,
  Undo2,
  Redo2,
  CheckCircle2,
  RefreshCw,
  Settings2,
  History,
  ArchiveRestore,
  Keyboard,
  X,
} from "lucide-react";
import {
  createProject,
  parseProject,
  serializeProject,
  parseSrt,
  exportSrt,
  exportNotesCsv,
  exportNotesMarkdown,
  safeFilename,
  MAX_PROJECT_BYTES,
  type Project,
} from "./domain";
import { download, uploadMedia, type AnalysisResult, type MediaInfo } from "./api";
import { useProject } from "./useProject";
import { Sidebar } from "./components/Sidebar";
import { MediaPlayer, type MediaPlayerHandle } from "./components/MediaPlayer";
import { CaptionEditor } from "./components/CaptionEditor";
import { EditorModes, WordEditor, type EditorMode } from "./components/WordEditor";
import { alignedWords } from "./wordTiming";
import type { CaptionEditRequest } from "./captionRestructure";
import { NotesPanel } from "./components/NotesPanel";
import { Timeline } from "./components/Timeline";
import { EditorWorkspace, PreviewWidthResizer } from "./components/EditorWorkspace";
import { WorkspaceShell } from "./components/WorkspaceShell";
import { WorkspaceModeSwitcher, workspaceModeForDialog } from "./components/WorkspaceModeSwitcher";
import { Dialog } from "./components/Dialog";
import { AnalysisDialog } from "./components/AnalysisDialog";
import { CutPanel } from "./components/CutPanel";
import { CaptionOnlyExports } from "./components/CaptionOnlyExports";
import { ThemeSelector } from "./components/ThemeSelector";
import { exportAss, exportSpeakerSrtZip } from "./subtitle-export";
import { YttExportPanel } from "./components/YttExportPanel";
import { useShortcuts } from "./useShortcuts";
import { adjacentCaptionId, formatShortcut, type ShortcutAction } from "./shortcuts";
import { saveBlob } from "./recordingStore";
import { buildKeepSpans, projectForEditedExport } from "./cuts";
import { useI18n } from "./i18n";
import { useBackgroundJob } from "./backgroundJob";
import { BackgroundJobStatus, BackgroundJobDialog } from "./components/BackgroundJobStatus";
import { bindProjectMedia, mediaLinkDecision, MediaSelectionGuard, sameMediaIdentity, uploadedMediaIdentity, type MediaIdentity } from "./mediaIdentity";
import { sourceUrl, type MediaSource } from "./mediaSource";
import { MediaReconnect, reconnectMessage } from "./mediaReconnect";
import { applyVoiceCandidate, appendOverlapCandidates, type SpeechToolSnapshot, type VoiceMatchResult, type OverlapResult, type OverlapSelection } from "./speechTools";
import { applySpeakerRecommendations, SPEAKER_REVIEW_STALE, type SpeakerReviewSnapshot } from "./speakerReview";
import { fitSpeakerEvidence, SPEAKER_EVIDENCE_BUDGET_NOTICE } from "./speakerEvidenceBudget";
import { SpeechToolsDialog } from "./components/SpeechToolsDialog";
import { usePreviewProxy } from "./components/usePreviewProxy";
import "./branding-links.css";
import "./components/render-dialog.css";

// Keep the basic subtitle and analysis workflow ready at startup. Fetch
// optional workspaces and media export tools only when they are opened.
const AudioMixerDialog=lazy(()=>import("./components/AudioMixerDialog").then(m=>({default:m.AudioMixerDialog})));
const RenderDialog=lazy(()=>import("./components/RenderDialog").then(m=>({default:m.RenderDialog})));
const LiveCaptureDialog=lazy(()=>import("./components/LiveCaptureDialog").then(m=>({default:m.LiveCaptureDialog})));
const JobHistoryDialog=lazy(()=>import("./components/JobHistoryDialog").then(m=>({default:m.JobHistoryDialog})));
const DocumentsDialog=lazy(()=>import("./components/DocumentsDialog").then(m=>({default:m.DocumentsDialog})));
const SpeakerReviewDialog=lazy(()=>import("./components/SpeakerReviewDialog").then(m=>({default:m.SpeakerReviewDialog})));
const SettingsDialog=lazy(()=>import("./components/SettingsDialog").then(m=>({default:m.SettingsDialog})));
const UpdateDialog=lazy(()=>import("./components/UpdateDialog").then(m=>({default:m.UpdateDialog})));
const ProjectRecoveryDialog=lazy(()=>import("./components/ProjectRecoveryDialog").then(m=>({default:m.ProjectRecoveryDialog})));
const ShortcutDialog=lazy(()=>import("./components/ShortcutDialog").then(m=>({default:m.ShortcutDialog})));

export default function App() {
  const {t} = useI18n();
  const background = useBackgroundJob();
  const { project, update, replace, undo, redo, canUndo, canRedo, saveState, recoveryWarning } =
    useProject();
  const [file, setFile] = useState<MediaSource | null>(null);
  const [provisional, setProvisional] = useState<File | null>(null);
  const previewSource = file ?? provisional;
  const [analysisApplied, setAnalysisApplied] = useState(0);
  const [originalUrl, setSource] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [revealCaption, setRevealCaption] = useState<{ id: string } | null>(null);
  const [captionEditRequest, setCaptionEditRequest] = useState<CaptionEditRequest | null>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>("captions");
  const [highlightWords, setHighlightWords] = useState(true);
  const [repeating, setRepeating] = useState(false);
  const [revealNote, setRevealNote] = useState<{ id: string } | null>(null);
  const [dialog, setDialog] = useState<"export" | "analysis" | "background" | "update" | "render" | "settings" | "documents" | "live" | "history" | "recovery" | "mixer" | "shortcuts" | "speaker-review" | "speech-tools" | null>(null);
  const [editedPreview, setEditedPreview] = useState(false);
  const [projectSession, setProjectSession] = useState(0);
  const [notice, setNotice] = useState("");
  const [mediaVerifying, setMediaVerifying] = useState(false);
  const [mediaStatus, setMediaStatus] = useState("");
  const mediaReconnect = useRef(new MediaReconnect());
  const restoreAttempt = useRef("");
  const mediaSelection = useRef(new MediaSelectionGuard());
  const connectedIdentity = useRef<{file:MediaSource;identity:MediaIdentity}|null>(null);
  const [confirm, setConfirm] = useState<{
    message: string;
    action: () => void;
    continueLabel?: string;
  } | null>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const analyzeAfterMedia = useRef(false);
  const projectInput = useRef<HTMLInputElement>(null);
  const srtInput = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MediaPlayerHandle>(null);
  const proxyPosition=useRef<number|null>(null);
  const proxy=usePreviewProxy(file,project,()=>{
    videoRef.current?.pause();
    proxyPosition.current=videoRef.current?.currentTime??time;
    setPlaying(false);
  });
  const source=proxy.url??originalUrl;
  useEffect(()=>{proxyPosition.current=null;},[file]);
  useEffect(()=>{
    if(proxyPosition.current!==null){
      playerRef.current?.seek(proxyPosition.current);
      proxyPosition.current=null;
    }
  },[source]);
  const projectRef = useRef(project);
  projectRef.current = project;
  const shortcuts = useShortcuts(runShortcut, dialog !== null || confirm !== null);
  useEffect(()=>()=>{mediaSelection.current.cancel();mediaReconnect.current.cancel();},[]);
  useEffect(() => {
    const bridge = window.voicesubsepDesktop, identity = project.mediaIdentity;
    if (!bridge?.restoreMedia || !identity || file) return;
    const key = `${projectSession}:${project.id}:${identity.sha256}:${identity.bytes}`;
    if (restoreAttempt.current === key) return;
    restoreAttempt.current = key;
    const token = mediaSelection.current.begin(project.id);
    setMediaVerifying(true); setMediaStatus("");
    void mediaReconnect.current.start(bridge, project.id, identity, result => {
      if (!mediaSelection.current.current(token, projectRef.current.id) || !sameMediaIdentity(identity, projectRef.current.mediaIdentity)) return;
      setMediaVerifying(false);
      if (result.status === "ready") {
        connectedIdentity.current = { file: result.source, identity };
        setFile(result.source); setMediaStatus("");
        setNotice(t("원본 위치와 내용을 확인하고 자동 연결했습니다."));
      } else setMediaStatus(reconnectMessage(result.status));
    });
    return () => {
      mediaReconnect.current.cancel();
      if (restoreAttempt.current === key) restoreAttempt.current = "";
      if (mediaSelection.current.current(token, projectRef.current.id)) setMediaVerifying(false);
    };
  }, [projectSession, project.id, project.mediaIdentity?.sha256, project.mediaIdentity?.bytes, file]);
  useEffect(() => {
    const input = mediaInput.current;
    const cancel = () => { analyzeAfterMedia.current = false; };
    input?.addEventListener("cancel", cancel);
    return () => input?.removeEventListener("cancel", cancel);
  }, []);
  const keepSpans = useMemo(()=>buildKeepSpans(project.cuts??[],project.duration),[project.cuts,project.duration]);
  useEffect(() => { if (!project.cuts?.length) setEditedPreview(false); }, [project.cuts]);
  const previewCaptions = useMemo(()=>{
    const mapped=editedPreview && project.cuts?.length ? projectForEditedExport(project) : null;
    const unresolved=new Set(mapped?.issues.map(i=>i.captionId));
    const captions=mapped ? mapped.project.captions.filter(c=>!unresolved.has(c.id)) : project.captions;
    return captions;
  },[project,editedPreview]);
  useEffect(() => {
    if (file && (connectedIdentity.current?.file !== file || !sameMediaIdentity(project.mediaIdentity,connectedIdentity.current?.identity))) {
      setFile(null);
      setPlaying(false);
      setNotice(t("복원된 프로젝트의 원본 미디어를 다시 연결하세요."));
    }
  }, [project.mediaIdentity, file]);
  useEffect(() => {
    if (!previewSource) {
      setSource(null);
      return;
    }
    const mediaSource = sourceUrl(previewSource);
    setSource(mediaSource.url);
    return mediaSource.release;
  }, [previewSource]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 7000);
    return () => clearTimeout(timer);
  }, [notice]);
  function runShortcut(action: ShortcutAction): boolean {
    switch (action) {
      case "save": save(); return true;
      case "open": projectInput.current?.click(); return true;
      case "new": guarded(t("새 프로젝트를 시작합니다. 현재 작업은 먼저 파일로 저장해 두세요."), () => changeProject(createProject())); return true;
      case "undo": if (canUndo) undo(); return canUndo;
      case "redo": if (canRedo) redo(); return canRedo;
      case "splitCursor": case "splitTime": case "mergePrevious": case "mergeNext": case "mergeSelected":
        changeEditorMode("captions"); setCaptionEditRequest({ action }); return true;
      case "play": if (source) playerRef.current?.toggle(); return !!source;
      case "back": seek(time - 5); return true;
      case "forward": seek(time + 5); return true;
      case "previousCaption":
      case "nextCaption": {
        const id = adjacentCaptionId(project.captions, selected, time, action === "previousCaption" ? -1 : 1);
        const caption = project.captions.find(item => item.id === id);
        if (!caption) return false;
        setSelected(caption.id); setRevealCaption({ id: caption.id }); setRevealNote(null); seek(caption.start); return true;
      }
      case "analyze": if (!mediaVerifying) { if (file) setDialog("analysis"); else chooseMedia(true); } return !mediaVerifying;
      case "export": videoRef.current?.pause();setDialog("export"); return true;
      case "shortcuts": setDialog("shortcuts"); return true;
    }
  }
  function changeEditorMode(mode: EditorMode) {
    if (mode === editorMode) return;
    playerRef.current?.stopRange();
    setCaptionEditRequest(null);
    setEditorMode(mode);
    if (mode === "captions" && selected) setRevealCaption({ id: selected });
    if (!selected && mode !== "captions") {
      setSelected(project.captions.find(c => c.start <= time && c.end > time)?.id ?? project.captions[0]?.id ?? null);
    }
  }
  function seek(t: number) {
    const end = Math.max(
      project.duration,
      ...project.captions.map((c) => c.end),
      ...project.notes.map((n) => n.end ?? n.start),
    );
    const safe = Math.max(0, Math.min(t, end || t));
    setTime(safe);
    if (source) playerRef.current?.seek(safe);
  }
  function preview(position: number, captionId?: string, speakerId?: string) {
    setRevealNote(null);
    const mediaDuration = videoRef.current?.duration;
    const safe = Math.max(
      0,
      mediaDuration !== undefined && Number.isFinite(mediaDuration)
        ? Math.min(position, mediaDuration)
        : position,
    );
    const active = project.captions
      .filter((c) => c.start <= safe && safe < c.end)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const caption =
      project.captions.find((c) => c.id === captionId) ??
      active.find(
        (c) => speakerId !== undefined && (c.speakerId ?? "") === speakerId,
      ) ??
      active[0];
    setSelected(caption?.id ?? null);
    // Each click is a fresh request, even when replaying the same caption.
    setRevealCaption(caption ? { id: caption.id } : null);
    setTime(safe);
    if (source) {
      setNotice("");
      playerRef.current?.preview(safe);
    }
    else setNotice(t("자막 위치를 표시했습니다. 재생하려면 원본 미디어를 연결하세요."));
  }
  function previewNote(id: string) {
    const note = project.notes.find((n) => n.id === id);
    if (!note) return;
    preview(note.start);
    setRevealNote({ id });
    if (!source) setNotice(t("메모 위치를 표시했습니다. 재생하려면 원본 미디어를 연결하세요."));
  }
  function save() {
    try {
      flushSync(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
      });
      const fitted = fitSpeakerEvidence(projectRef.current, MAX_PROJECT_BYTES);
      const serialized = serializeProject(fitted.project);
      download(
        `${safeFilename(projectRef.current.name)}.voicesub.json`,
        serialized,
        "application/json",
      );
      setNotice(
        t("프로젝트를 저장했습니다. 원본 미디어 파일은 별도로 보관하세요.") + (fitted.reduced ? ` ${t(SPEAKER_EVIDENCE_BUDGET_NOTICE)}` : ""),
      );
    } catch (e) {
      setNotice(t("저장 전 확인: {error}",{error:(e as Error).message}));
    }
  }
  async function readSmall(f: File) {
    if (f.size > MAX_PROJECT_BYTES)
      throw new Error(t("프로젝트·SRT 파일은 8 MiB 이하만 가져올 수 있습니다."));
    return f.text();
  }
  function changeProject(next: Project) {
    mediaSelection.current.cancel();
    mediaReconnect.current.cancel();
    connectedIdentity.current=null;
    videoRef.current?.pause();
    analyzeAfterMedia.current = false;
    // A project switch ends the entire editor session, including retained input
    // drafts and media callbacks. Even reopening the same project starts fresh.
    flushSync(() => {
      replace(next);
      setMediaVerifying(false);
      setMediaStatus("");
      setConfirm(null);
      setProjectSession((session) => session + 1);
      setProvisional(null);
      setAnalysisApplied(0);
      setEditorMode("captions");
      setCaptionEditRequest(null);
      setRepeating(false);
      setFile(null);
      setSource(null);
      setTime(0);
      setSelected(null);
      setRevealCaption(null);
      setRevealNote(null);
      setPlaying(false);
      setEditedPreview(false);
      setDialog(null);
      setNotice("");
    });
  }
  function guarded(message: string, action: () => void) {
    const current=projectRef.current;
    if (current.captions.length || current.notes.length || current.cuts?.length || current.documents?.items.length || current.audioMix?.tracks.length)
      setConfirm({ message, action });
    else action();
  }
  function chooseMedia(analyze = false) {
    analyzeAfterMedia.current = analyze;
    mediaInput.current?.click();
  }
  function rememberOriginal(selectedFile: File, media: MediaInfo, projectId: string) {
    const bridge = window.voicesubsepDesktop;
    if (!bridge?.rememberMedia) return;
    void bridge.rememberMedia(selectedFile, { projectId, identity: uploadedMediaIdentity(media, selectedFile.size), mediaId: media.id }).then(result => {
      if (!result.remembered && projectRef.current.id === projectId && connectedIdentity.current?.file === selectedFile) setMediaStatus("원본 위치를 기억하지 못했습니다. 다음에 프로젝트를 열 때 다시 연결해야 합니다.");
    }).catch(() => { if (projectRef.current.id === projectId && connectedIdentity.current?.file === selectedFile) setMediaStatus("원본 위치를 기억하지 못했습니다. 다음에 프로젝트를 열 때 다시 연결해야 합니다."); });
  }
  function cancelMediaSelection(){
    mediaSelection.current.cancel();
    mediaReconnect.current.cancel();
    if(provisional&&!file){videoRef.current?.pause();setPlaying(false);setTime(0);}
    setProvisional(null);
    setMediaVerifying(false);
  }
  function connectVerifiedFile(selectedFile:File,media:MediaInfo,analyze:boolean,allowLegacy=false,previewing=false) {
    const identity=uploadedMediaIdentity(media,selectedFile.size);
    // Update the project before connecting its File, so undo can disconnect a
    // different identity without ever silently playing it as the old source.
    const next=parseProject(JSON.stringify(bindProjectMedia(projectRef.current,media,selectedFile.name,allowLegacy)));
    if(!previewing||analyze)videoRef.current?.pause();
    if(!previewing&&videoRef.current?.readyState)videoRef.current.currentTime=0;
    connectedIdentity.current={file:selectedFile,identity};
    flushSync(()=>{
      update(next);
      setFile(selectedFile);
      if(!previewing){setTime(0);setPlaying(false);}
    });
    setMediaStatus(""); rememberOriginal(selectedFile,media,next.id);
    setNotice(t("원본 파일을 확인하고 연결했습니다."));
    if(analyze)setDialog("analysis");
  }
  async function selectMedia(selectedFile:File,analyze:boolean) {
    mediaReconnect.current.cancel();
    const token=mediaSelection.current.begin(projectRef.current.id);
    // A local preview may start before hashing only for an empty project.
    // No analysis or export gets the File until identity checks have passed.
    const p=projectRef.current;
    const previewing=!file && !p.mediaIdentity && !p.mediaName && !p.captions.length &&
      !p.notes.length && !p.cuts?.length && !p.audioMix?.tracks.length && !p.documents?.items.length;
    setProvisional(previewing ? selectedFile : null);
    setMediaVerifying(true);setMediaStatus("");setNotice("");
    try {
      const media=await uploadMedia(selectedFile);
      if(!mediaSelection.current.current(token,projectRef.current.id))return;
      const identity=uploadedMediaIdentity(media,selectedFile.size);
      const decision=mediaLinkDecision(projectRef.current,identity);
      const action=(newProject=false,allowLegacy=false)=>{
        if(!mediaSelection.current.current(token,projectRef.current.id))return;
        try {
          if(newProject){
            const next=bindProjectMedia({...createProject(projectRef.current.speakerCount),name:selectedFile.name.replace(/\.[^.]+$/u,"")||selectedFile.name},media,selectedFile.name);
            changeProject(parseProject(JSON.stringify(next)));
            connectedIdentity.current={file:selectedFile,identity};setFile(selectedFile);
            rememberOriginal(selectedFile,media,next.id);
            if(analyze)setDialog("analysis");
          } else connectVerifiedFile(selectedFile,media,analyze,allowLegacy,previewing);
        }catch(error){setNotice(t((error as Error).message));}
      };
      if(decision==="different")setConfirm({
        message:t("선택한 파일은 프로젝트에 등록된 원본과 내용이 다릅니다. 기존 자막·메모·컷을 재사용하지 않고 새 프로젝트로 시작합니다. 현재 작업이 필요하면 먼저 저장하세요."),
        continueLabel:t("이 파일로 새 프로젝트 시작"),action:()=>action(true),
      });
      else if(decision==="legacy")setConfirm({
        message:t("이 프로젝트에는 원본 해시가 없어 같은 원본인지 자동 확인할 수 없습니다. 선택한 파일이 원본인지 직접 확인하세요. 계속하면 기존 자막·메모·컷 시간을 유지하고 이 파일을 앞으로의 원본 기준으로 등록합니다."),
        continueLabel:t("원본으로 확인하고 연결"),action:()=>action(false,true),
      });
      else action();
    }catch(error){
      if(mediaSelection.current.current(token,projectRef.current.id)){
        if(!file){videoRef.current?.pause();setPlaying(false);setTime(0);}
        setNotice(t((error as Error).message));
      }
    }
    finally{if(mediaSelection.current.current(token,projectRef.current.id)){setMediaVerifying(false);setProvisional(null);}}
  }
  async function openRecording(recording:File,result?:AnalysisResult) {
    mediaReconnect.current.cancel();
    const token=mediaSelection.current.begin(projectRef.current.id);
    setDialog(null);setMediaVerifying(true);setNotice("");
    try {
      const media=await uploadMedia(recording);
      if(!mediaSelection.current.current(token,projectRef.current.id))return;
      const identity=uploadedMediaIdentity(media,recording.size);
      const next=parseProject(JSON.stringify(bindProjectMedia({
        ...createProject(projectRef.current.speakerCount),name:recording.name.replace(/\.[^.]+$/u,"")||recording.name,
      },media,recording.name)));
      if(result){next.captions=result.captions;next.speakers=result.speakers;next.duration=result.duration;}
      const valid=parseProject(JSON.stringify(next));
      guarded(t("녹음으로 새 프로젝트를 시작합니다. 현재 작업은 먼저 파일로 저장해 두세요."),()=>{
        if(!mediaSelection.current.current(token,projectRef.current.id))return;
        changeProject(valid);connectedIdentity.current={file:recording,identity};setFile(recording);
        if(result)setNotice(t("분석 결과를 적용했습니다. 목소리를 확인해 인물 이름을 지정하세요."));
        else setDialog("analysis");
      });
    }catch(error){if(mediaSelection.current.current(token,projectRef.current.id))setNotice(t((error as Error).message));}
    finally{if(mediaSelection.current.current(token,projectRef.current.id))setMediaVerifying(false);}
  }
  function applyAnalysis(result: AnalysisResult) {
    try {
      const fitted = fitSpeakerEvidence({ ...project, duration: result.duration, captions: result.captions,
        speakers: result.speakers.length ? result.speakers : project.speakers }, MAX_PROJECT_BYTES);
      const next = parseProject(
        JSON.stringify(fitted.project),
      );
      update(next);
      setSelected(null);
      setEditorMode("captions");
      setCaptionEditRequest(null);
      setAnalysisApplied(n=>n+1);
      setDialog(null);
      setNotice(
        t("분석 결과를 적용했습니다. 목소리를 확인해 인물 이름을 지정하세요.") + (fitted.reduced ? ` ${t(SPEAKER_EVIDENCE_BUDGET_NOTICE)}` : ""),
      );
    } catch (e) {
      setNotice(t("분석 결과를 적용할 수 없습니다: {error}",{error:(e as Error).message}));
    }
  }
  function applySpeakerReview(snapshot: SpeakerReviewSnapshot, ids: ReadonlySet<string>) {
    let applied = false;
    update(previous => {
      const next = applySpeakerRecommendations(previous, snapshot, projectSession, ids);
      applied = next !== previous;
      return next;
    });
    if (!applied) throw new Error(SPEAKER_REVIEW_STALE);
    videoRef.current?.pause();
    const id = ids.values().next().value;
    if (id) { setSelected(id); setRevealCaption({ id }); }
    setDialog(null);
    setNotice(t("선택한 후보 {count}개를 적용했습니다. 원문·시간은 유지하며 실행 취소할 수 있습니다.", { count: ids.size }));
  }
  function applyAcousticVoice(snapshot: SpeechToolSnapshot, result: VoiceMatchResult, captionId: string) {
    update(previous => applyVoiceCandidate(previous, snapshot, projectSession, result, captionId));
    setSelected(captionId);
    setDialog(null);
    setNotice(t("목소리 후보를 적용했습니다. 원문·시간을 유지하며 실행 취소할 수 있습니다."));
  }
  function applyOverlapExperiment(snapshot: SpeechToolSnapshot, result: OverlapResult, choices: OverlapSelection[]) {
    update(previous => appendOverlapCandidates(previous, snapshot, projectSession, result, choices));
    setDialog(null);
    setNotice(t("선택한 분리 후보를 추가했습니다. 기존 자막은 유지하며 실행 취소할 수 있습니다."));
  }
  function exportText(kind: "srt" | "md" | "csv", speakerId?: string | null, includeNames=true) {
    try {
      const base = safeFilename(project.name);
      const person =
        speakerId === undefined
          ? ""
          : `-${safeFilename(project.speakers.find((s) => s.id === speakerId)?.name ?? t("미배정"))}`;
      if (kind === "srt")
        download(
          `${base}${person}${includeNames?"":"-dialogue"}.srt`,
          exportSrt(project, speakerId, includeNames),
          "application/x-subrip;charset=utf-8",
        );
      if (kind === "md")
        download(
          `${base}-notes.md`,
          exportNotesMarkdown(project),
          "text/markdown;charset=utf-8",
        );
      if (kind === "csv")
        download(
          `${base}-notes.csv`,
          exportNotesCsv(project),
          "text/csv;charset=utf-8",
        );
      setNotice(t("내보내기 파일을 생성했습니다."));
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  function exportBundle(kind: "ass" | "word-ass" | "zip") {
    try {
      const name = safeFilename(project.name);
      if (kind !== "zip") download(`${name}${kind === "word-ass" ? "-words" : ""}.ass`, exportAss(project, kind === "word-ass"), "text/plain;charset=utf-8");
      else saveBlob(new Blob([new Uint8Array(exportSpeakerSrtZip(project))], { type: "application/zip" }), `${name}-speakers.zip`);
      setNotice(t("내보내기 파일을 생성했습니다."));
    } catch (error) { setNotice((error as Error).message); }
  }
  const reviewCount = project.captions.filter(
    (c) => c.reasons.length && !c.reviewed,
  ).length;
  return (
    <div className="app-shell">
      <header className="app-header">
        <a
          className="brand"
          href="https://github.com/LiveTrack-X/VOICESUBSEP"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="VOICESUBSEP · GitHub repository"
        >
          <img className="brand-icon" src="/app-icon.png" width={30} height={30} alt="" />
          <span>VOICESUBSEP</span>
          <span className="version">{version}</span>
        </a>
        <div className="project-title">
          <input
            aria-label={t("프로젝트 이름")}
            maxLength={160}
            value={project.name}
            onChange={(e) => update((p) => ({ ...p, name: e.target.value }))}
            onBlur={() => {
              if (!project.name.trim())
                update((p) => ({ ...p, name: t("새 자막 프로젝트") }));
            }}
          />
        </div>
        <div className="header-actions">
          <ThemeSelector />
          <button aria-label={t("단축키 허브")} title={`${t("단축키 허브")} · ${formatShortcut(shortcuts.bindings.shortcuts)}`} className="icon-button shortcut-hub-button" onClick={() => setDialog("shortcuts")}>
            <Keyboard size={17} />
          </button>
          <button aria-label={t("설정 및 오류 로그")} title={t("설정 및 오류 로그")} className="icon-button settings-button" onClick={() => setDialog("settings")}>
            <Settings2 size={17} />
          </button>
          {window.voicesubsepDesktop && (
            <button aria-label={t("앱 업데이트")} title={t("앱 업데이트")} className="icon-button" onClick={() => setDialog("update")}>
              <RefreshCw size={17} />
            </button>
          )}
          <button
            className="icon-button"
            aria-label={t("실행 취소")}
            disabled={!canUndo}
            onClick={undo}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="icon-button"
            aria-label={t("다시 실행")}
            disabled={!canRedo}
            onClick={redo}
          >
            <Redo2 size={17} />
          </button>
          <span className="action-divider" />
          <button
            aria-label={t("새 프로젝트")}
            onClick={() =>
              guarded(
                t("새 프로젝트를 시작합니다. 현재 작업은 먼저 파일로 저장해 두세요."),
                () => changeProject(createProject()),
              )
            }
          >
            <FilePlus2 size={16} />
            <span>{t("새로")}</span>
          </button>
          <button
            aria-label={t("프로젝트 열기")}
            onClick={() => projectInput.current?.click()}
          >
            <FolderOpen size={16} />
            <span>{t("열기")}</span>
          </button>
          <button aria-label={t("프로젝트 저장")} onClick={save}>
            <Save size={16} />
            <span>{t("저장")}</span>
          </button>
          {!!project.captions.length && <button className="quick-srt" title={t("원본 시간으로 자막만 저장")}
            onClick={()=>exportText("srt")}><Download size={16}/>SRT</button>}
          <button className="primary" onClick={() => {videoRef.current?.pause();setDialog("export");}}>
            <Download size={16} />{t("내보내기")}</button>
        </div>
      </header>
      <WorkspaceModeSwitcher
        mode={workspaceModeForDialog(dialog)}
        onSelect={mode => setDialog(mode === "documents" ? "documents" : mode === "recording" ? "live" : null)}
      />
      <WorkspaceShell key={`${project.id}:${projectSession}`} sidebar={<Sidebar
          project={project}
          update={update}
          hasMedia={!!file}
          previewControls={mediaVerifying?null:proxy.controls}
          mediaVerifying={mediaVerifying}
          mediaStatus={mediaStatus ? t(mediaStatus) : undefined}
          busy={dialog === "analysis" || mediaVerifying}
          onMedia={() => chooseMedia()}
          onAnalyze={() => file ? setDialog("analysis") : chooseMedia(true)}
        />}>
        <EditorWorkspace noteReveal={revealNote} analysisApplied={analysisApplied} modes={<EditorModes mode={editorMode} onChange={changeEditorMode}/>} tools={<>
          <button className="quick-transcribe" disabled={mediaVerifying} onClick={()=>file ? setDialog("analysis") : chooseMedia(true)}>{t("자막 추출")}</button>
          <button disabled={!project.captions.some(caption => caption.speakerId === null)} onClick={() => setDialog("speaker-review")}>{t("미배정 보완 검토")}</button>
          <button onClick={() => setDialog("speech-tools")}>{t("음성 보완 도구")}</button>
          <button onClick={() => setDialog("mixer")}>{t("오디오 트랙 믹서")}</button>
          <button onClick={()=>setDialog("history")}><History size={15}/>{t("작업 이력·저장 공간")}</button>
          <button className={recoveryWarning?"recovery-warning":""} onClick={()=>setDialog("recovery")}><ArchiveRestore size={15}/>{t("자동 저장 복구")}</button>
        </>}>
          <div className="editor-upper">
            <div className="editor-center">
              <MediaPlayer
                controlRef={playerRef}
                source={source}
                videoRef={videoRef}
                time={time}
                duration={project.duration}
                setTime={setTime}
                onDuration={(duration) => {
                  if (!file || mediaVerifying || proxy.url) return;
                  if(project.cuts?.length && (Math.abs(duration-project.duration)>0.15 || project.cuts.some(c=>c.end>duration))){
                    videoRef.current?.pause();setFile(null);setPlaying(false);
                    setNotice(t("원본 길이가 프로젝트와 다릅니다. 같은 원본 파일을 연결하세요."));return;
                  }
                  if(duration!==project.duration)update((p) => ({ ...p, duration }));
                }}
                onMedia={() => chooseMedia()}
                playing={playing}
                setPlaying={setPlaying}
                captions={previewCaptions}
                highlightWords={editorMode !== "captions" && highlightWords}
                onRepeat={setRepeating}
                onPositionChange={playing || editedPreview ? undefined : (id,position,align) => update(p => ({
                  ...p,captions:p.captions.map(c=>c.id===id?{...c,style:{...c.style,position,align}}:c)
                }))}
                speakers={project.speakers}
                selected={project.captions.find((c) => c.id === selected)}
                keepSpans={editedPreview && project.cuts?.length ? keepSpans : undefined}
              />
              <CutPanel project={project} update={update} time={time} selected={project.captions.find(c=>c.id===selected)} preview={preview} editedPreview={editedPreview} setEditedPreview={setEditedPreview} onExport={()=>{videoRef.current?.pause();setDialog("render");}}
                previewRange={(from,to)=>{flushSync(()=>setEditedPreview(false));playerRef.current?.previewRange(from,to);}} stopPreview={()=>videoRef.current?.pause()} mediaAvailable={!!source}/>
              <PreviewWidthResizer/>
              {editorMode === "captions" ? <CaptionEditor
                editRequest={captionEditRequest}
                project={project}
                playing={playing}
                followSuspended={dialog !== null || confirm !== null}
                update={update}
                preview={preview}
                reveal={revealCaption}
                selected={selected}
                setSelected={setSelected}
                onImport={() => srtInput.current?.click()}
                onError={setNotice}
                time={time}
              /> : <WordEditor mode={editorMode} project={project} update={update} file={file}
                highlight={highlightWords} setHighlight={setHighlightWords} reveal={revealCaption}
                selected={selected} setSelected={setSelected} time={time} playing={playing} videoRef={videoRef}
                repeating={repeating} stopRange={() => playerRef.current?.stopRange()}
                seek={position => { flushSync(() => setEditedPreview(false)); seek(position); }}
                playRange={(start, end, repeat) => {
                  flushSync(() => setEditedPreview(false));
                  playerRef.current?.previewRange(start, end, repeat);
                }}
                playEdited={start => {
                  flushSync(() => setEditedPreview(true));
                  playerRef.current?.preview(Math.max(0, start - 1.2));
                }}
                editCaption={() => changeEditorMode("captions")} onError={setNotice}/>}
            </div>
            <NotesPanel
              project={project}
              update={update}
              time={time}
              seek={seek}
              reveal={revealNote}
              onError={setNotice}
            />
          </div>
          <Timeline
            previewWord={(position,id)=>{
              flushSync(()=>{setEditedPreview(false);if(editorMode==="captions")changeEditorMode("words");});
              preview(position,id);
            }}
            previewRange={(from,to)=>{flushSync(()=>setEditedPreview(false));playerRef.current?.previewRange(from,to);}}
            stopRange={()=>playerRef.current?.stopRange()}
            restructureCaption={(id, action) => { changeEditorMode("captions"); setSelected(id); setCaptionEditRequest({ id, action }); }}
            project={project}
            file={file}
            update={update}
            onError={setNotice}
            time={time}
            preview={preview}
            selected={selected}
            previewNote={previewNote}
            selectedNote={revealNote?.id ?? null}
            seek={seek}
            editCaption={(id) => { changeEditorMode("captions"); setSelected(id); setRevealCaption({ id }); setRevealNote(null); }}
            editNote={(id) => setRevealNote({ id })}
          />
        </EditorWorkspace>
      </WorkspaceShell>
      <footer className="status-bar">
        <span className="status-attribution">
          <a className="creator-link" href="https://github.com/LiveTrack-X" target="_blank" rel="noopener noreferrer">Created by LiveTrack</a>
          <span className="status-dot" aria-hidden="true">·</span>
          <CheckCircle2 size={13} />
          {t(saveState)}
        </span>
        <span>
          {t("{count}개 자막",{count:project.captions.length})}<span className="status-dot">·</span>
          {t("검수 필요 {count}",{count:reviewCount})}
          <span className="status-dot">·</span>
          {t("{count}개 노트",{count:project.notes.length})}
        </span>
        <span>{t("로컬 작업")}<span className="status-dot">·</span>v{version}
        </span>
        <BackgroundJobStatus snapshot={background.snapshot} onOpen={()=>setDialog("background")} onDismiss={background.dismiss}/>
        {mediaVerifying&&<span role="status">{t("원본 파일 확인 중… 큰 파일은 시간이 걸릴 수 있습니다.")} <button onClick={cancelMediaSelection}>{t("연결 취소")}</button></span>}
      </footer>
      <input
        className="sr-only"
        tabIndex={-1}
        ref={mediaInput}
        type="file"
        accept="video/*,audio/*,.mkv,.mov,.flac,.m4a"
        onChange={(e) => {
          const f = e.target.files?.[0];
          const analyze = analyzeAfterMedia.current;
          analyzeAfterMedia.current = false;
          e.target.value = "";
          if (!f) return;
          void selectMedia(f,analyze);
        }}
      />
      <input
        className="sr-only"
        tabIndex={-1}
        ref={projectInput}
        type="file"
        accept=".json"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const p = parseProject(await readSmall(f));
            guarded(
              t("저장한 프로젝트를 엽니다. 현재 작업은 먼저 파일로 저장해 두세요."),
              () => changeProject(p),
            );
          } catch (error) {
            setNotice((error as Error).message);
          }
        }}
      />
      <input
        className="sr-only"
        tabIndex={-1}
        ref={srtInput}
        type="file"
        accept=".srt"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const captions = parseSrt(await readSmall(f));
            const action = () => {
              update((p) => ({
                ...p,
                captions,
                duration: p.mediaName ? p.duration : Math.max(p.duration, ...captions.map((c) => c.end)),
              }));
              setSelected(null);
              setNotice(t("SRT를 가져왔습니다. 화자를 직접 지정하세요."));
            };
            if (project.captions.length)
              setConfirm({
                message:
                  t("SRT의 자막으로 현재 자막을 교체합니다. 노트는 유지됩니다."),
                action,
              });
            else action();
          } catch (error) {
            setNotice((error as Error).message);
          }
        }}
      />
      {notice && (
        <div className="toast" role="status">
          {notice}
          <button aria-label={t("알림 닫기")} onClick={() => setNotice("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {confirm && (
        <Dialog title={t("작업 전환")} onClose={() => setConfirm(null)}>
          <p>{confirm.message}</p>
          <div className="dialog-actions">
            <button onClick={() => setConfirm(null)}>{t("취소")}</button>
            <button onClick={save}>{t("현재 프로젝트 저장")}</button>
            <button
              className="primary"
              onClick={() => {
                confirm.action();
                setConfirm(null);
              }}
            >{confirm.continueLabel??t("계속")}</button>
          </div>
        </Dialog>
      )}
      {dialog === "analysis" && file && (
        <AnalysisDialog
          file={file}
          project={project}
          onClose={() => setDialog(null)}
          onApply={applyAnalysis}
          onVocabularySave={terms => update(previous => ({ ...previous, vocabulary: terms }))}
          onJob={background.track}
          onMediaReady={duration=>{if(Number.isFinite(duration)&&duration>0)update(p=>p.duration>0?p:{...p,duration});}}
        />
      )}
      {dialog === "background" && <BackgroundJobDialog snapshot={background.snapshot} project={project} file={file} onClose={()=>setDialog(null)} onApply={applyAnalysis} onRetry={background.retry}/>}
      <Suspense fallback={<div role="status" className="dialog-backdrop">{t("불러오는 중…")}</div>}>
      {dialog === "speaker-review" && <SpeakerReviewDialog key={projectSession} project={project} session={projectSession}
        mediaAvailable={!!source} playing={playing} onStop={() => videoRef.current?.pause()} onClose={() => setDialog(null)} onApply={applySpeakerReview}
        onListen={(start, end, captionId) => {
          if (!source) return;
          flushSync(() => setEditedPreview(false));
          setSelected(captionId); setTime(start); playerRef.current?.previewRange(start, end);
        }}/>}
      {dialog === "speech-tools" && <SpeechToolsDialog key={projectSession} project={project} session={projectSession}
        file={file} selectedCaptionId={selected} onClose={() => setDialog(null)} onUpdate={update}
        onApplyVoice={applyAcousticVoice} onApplyOverlap={applyOverlapExperiment}/>}
      {dialog === "shortcuts" && <ShortcutDialog bindings={shortcuts.bindings} status={shortcuts.status} onSave={shortcuts.save} onClose={() => setDialog(null)}/>}
      {dialog === "export" && (
        <Dialog title={t("자막과 노트 내보내기")} onClose={() => setDialog(null)}>
          <p className="dialog-intro">{t("기본 자막과 노트는 원본 시간으로 저장합니다. 컷을 반영하려면 편집본 자막을 선택하세요.")}</p>
          <div className="export-section">
            <div className="render-line">
              <h3>{t("자막만 저장")}</h3>
              <button disabled={!file||mediaVerifying} onClick={()=>setDialog("render")}>{t("영상 내보내기")}</button>
            </div>
            <p>{t("자막 파일만 내보낼 때는 원본 영상이나 렌더링이 필요하지 않습니다.")}</p>
            <div className="export-speakers">
              <button disabled={!project.captions.length} onClick={() => exportText("srt")}>
                <Download size={16} />{t("통합 SRT")}</button>
              <button disabled={!project.captions.length} onClick={()=>exportText("srt",undefined,false)}>{t("대사만 SRT")}</button>
            </div>
            <p>{t("동시에 말한 대사는 같은 시간 구간에 여러 줄로 출력합니다. SRT에는 스타일이 포함되지 않으며, 스타일은 프로젝트 JSON에 저장됩니다.")}</p>
            <div className="export-speakers">
              <button disabled={!project.captions.length} onClick={()=>exportBundle("ass")}>{t("스타일 포함 ASS")}</button>
              <button disabled={!project.captions.some(c => alignedWords(c))} onClick={()=>exportBundle("word-ass")}>{t("단어 강조 ASS")}</button>
              <button disabled={!project.captions.length} onClick={()=>exportBundle("zip")}>{t("인물별 SRT 묶음 ZIP")}</button>
            </div>
            <p>{t("ASS는 색상·크기·위치를 포함합니다. 글꼴과 줄바꿈은 재생기마다 다를 수 있습니다.")}</p>
            <p>{t("단어 강조는 시간이 일치하는 자막에만 적용됩니다.")}</p>
            <div className="export-speakers">
              {project.speakers
                .filter((s) =>
                  project.captions.some((c) => c.speakerId === s.id),
                )
                .map((s) => (
                  <button key={s.id} onClick={() => exportText("srt", s.id)}>
                    <span
                      className="speaker-dot"
                      style={{ background: s.color }}
                    />
                    {s.name} SRT
                  </button>
                ))}
              {project.captions.some((c) => !c.speakerId) && (
                <button onClick={() => exportText("srt", null)}>{t("미배정 SRT")}</button>
              )}
            </div>
            <p>{t("인물별 파일은 각각 가져와 트랙에 배치하세요. 색상과 위치는 편집기에서 지정합니다.")}</p>
          </div>
          <CaptionOnlyExports project={project}/>
          <YttExportPanel project={project}/>
          <div className="export-section">
            <h3>{t("편집 노트")}</h3>
            <button
              disabled={!project.notes.length}
              onClick={() => exportText("md")}
            >
              Markdown
            </button>
            <button
              disabled={!project.notes.length}
              onClick={() => exportText("csv")}
            >
              CSV
            </button>
            <p>{t("시간코드, 분류, 내용, 완료 상태를 포함합니다.")}</p>
          </div>
          <div className="dialog-actions">
            <button onClick={save}>
              <Save size={16} />{t("프로젝트 JSON 저장")}</button>
            <button onClick={() => setDialog(null)}>{t("닫기")}</button>
          </div>
        </Dialog>
      )}
      {dialog === "update" && <UpdateDialog onClose={() => setDialog(null)} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === "mixer" && <AudioMixerDialog project={project} file={file} initialTime={time} onSave={audioMix => update(current => ({ ...current, audioMix }))} onClose={() => setDialog(null)}/>}
      {dialog === "documents" && <DocumentsDialog project={project} update={update} onClose={()=>setDialog(null)} onSource={(position,id)=>preview(position,id)}
        time={time} playing={playing} mediaAvailable={!!source} onTogglePlayback={()=>playerRef.current?.toggle()}/>}
      {dialog === "history" && <JobHistoryDialog project={project} file={file} onClose={()=>setDialog(null)} onApplyAnalysis={applyAnalysis}/>}
      {dialog === "recovery" && <ProjectRecoveryDialog onClose={()=>setDialog(null)} onRestore={next=>{setDialog(null);guarded(t("복구본을 엽니다. 현재 작업은 먼저 파일로 저장해 두세요."),()=>changeProject(next));}}/>}
      {dialog === "live" && <LiveCaptureDialog speakerCount={project.speakerCount} onClose={()=>setDialog(null)} onLiveResult={(recording,result)=>{void openRecording(recording,result);}} onUse={recording=>{void openRecording(recording);}}/>}
      {dialog === "render" && <RenderDialog project={project} file={file} playhead={time} onClose={()=>setDialog(null)}
        onReview={id=>{
          const caption=project.captions.find(c=>c.id===id);
          if(!caption)return;
          flushSync(()=>{setDialog(null);changeEditorMode("captions");setEditedPreview(false);setSelected(id);setRevealCaption({id});});
          seek(caption.start);
        }}/>}
      </Suspense>
    </div>
  );
}
