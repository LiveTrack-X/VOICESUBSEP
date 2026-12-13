import { useLayoutEffect, useMemo, useState } from "react";
import { request, uploadMedia, type MediaInfo } from "../api";
import { COHERE_ASR_LANGUAGES } from "../cloudAsr";
import { formatTime, type Caption, type Project, type Word } from "../domain";
import { useI18n } from "../i18n";
import { ASR_LANGUAGES, languageName } from "../languages";
import { assertProjectMedia } from "../mediaIdentity";
import type { MediaSource } from "../mediaSource";
import { loadAnalysisPreferences } from "../settings";
import { makeSpeechToolSnapshot, type SpeechToolJob } from "../speechTools";
import { applyWordSuggestion, parseLocalModels, WORD_RANGE_ERROR, wordSelection, wordSuggestion, type WordSuggestion } from "../wordRetranscription";
import { Dialog } from "./Dialog";
import { SpeechToolRunner } from "./SpeechToolsDialog";
import "./word-retranscribe.css";

type Props = {
  project: Project;
  file: MediaSource;
  caption: Caption;
  first: number;
  last: number;
  update: (change: (project: Project) => Project) => void;
  onClose: () => void;
};

function languages(model: string): readonly string[] {
  return model.startsWith("cohere-") ? COHERE_ASR_LANGUAGES : ASR_LANGUAGES;
}

function modelLabel(model: string) {
  return model.startsWith("cohere-") ? "Cohere Transcribe 2 · " + model.slice(7) : "Whisper · " + model.slice(8);
}

function Timings({ title, words }: { title: string; words: Word[] }) {
  return <div>
    <strong>{title}</strong>
    <ol>{words.map((word, index) => <li key={index}>
      <span>{word.text.trim()}</span>
      <span>{formatTime(word.start)} – {formatTime(word.end)}</span>
    </li>)}</ol>
  </div>;
}

export function WordRetranscribeDialog({ project, file, caption, first, last, update, onClose }: Props) {
  const { t, locale } = useI18n();
  const range = useMemo(() => wordSelection(caption, first, last), [caption, first, last]);
  const [runner] = useState(() => new SpeechToolRunner());
  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [track, setTrack] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [language, setLanguage] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<SpeechToolJob | null>(null);
  const [candidate, setCandidate] = useState<WordSuggestion | null>(null);
  const [error, setError] = useState("");

  function reset() {
    runner.cancel();
    setJob(null);
    setBusy(false);
    setCandidate(null);
    setError("");
  }

  useLayoutEffect(() => {
    let active = true;
    reset();
    setMedia(null);
    setModels([]);
    if (!range || !project.captions.includes(range.caption)) {
      setError(WORD_RANGE_ERROR);
      return;
    }
    void Promise.all([uploadMedia(file), request<unknown>("/api/speech-tools/retranscription-models")])
      .then(([info, available]) => {
        if (!active) return;
        assertProjectMedia(project, info);
        const options = parseLocalModels(available);
        const initialTrack = info.audioTracks[0];
        if (!initialTrack || range.end > info.duration) throw new Error(WORD_RANGE_ERROR);
        if (!options.length) throw new Error("선택한 로컬 모델이 없습니다. 모델 준비를 마친 뒤 다시 시도하세요.");
        const saved = loadAnalysisPreferences().settings;
        const preferred = saved.localAsrEngine === "cohere" ? "cohere-" + (saved.cohereModel ?? "nano") : "whisper-" + saved.whisperModel;
        const selected = options.includes(preferred) ? preferred : options[0]!;
        setMedia(info);
        setTrack(initialTrack.index);
        setModels(options);
        setModel(selected);
        setLanguage(languages(selected).includes(saved.language) ? saved.language : "auto");
      })
      .catch(failure => { if (active) setError((failure as Error).message); });
    return () => { active = false; runner.cancel(); };
  }, [file, project, range, runner]);

  function run() {
    if (busy || !range || !media || !models.includes(model)) return;
    reset();
    try {
      const snapshot = makeSpeechToolSnapshot(project, 0, media, track);
      const payload = { mediaId: snapshot.mediaId, sourceIdentity: snapshot.sourceIdentity, audioTrack: track,
        start: range.start, end: range.end, language,
        ...(model.startsWith("cohere-") ? { localAsrEngine: "cohere", cohereModel: model.slice(7) }
          : { localAsrEngine: "whisper", whisperModel: model.slice(8), vocabulary: project.vocabulary ?? [] }) };
      setBusy(true);
      void runner.start("word-retranscribe", payload,
        current => { setJob(current); if (current.status === "cancelled") setBusy(false); },
        completed => { setCandidate(wordSuggestion(snapshot, range, model, language, completed)); setBusy(false); },
        failure => { setBusy(false); setError(failure.message); });
    } catch (failure) { setBusy(false); setError((failure as Error).message); }
  }

  function close() { runner.cancel(); onClose(); }
  function accept() {
    if (!candidate) return;
    try {
      update(current => applyWordSuggestion(current, candidate));
      close();
    } catch (failure) { setError((failure as Error).message); }
  }

  return <Dialog title={t("선택 구간 재전사")} onClose={close}>
    <div className="word-asr">
      {range && <>
        <p className="muted">{formatTime(range.start)} – {formatTime(range.end)} · {t("이 기기에서만 처리합니다.")}</p>
        <div className="word-asr-before">
          <strong>{t("기존 문구")}</strong>
          <p>{caption.text.slice(0, range.from)}<mark>{range.text}</mark>{caption.text.slice(range.to)}</p>
        </div>
      </>}
      {!media && !error && <p role="status">{t("원본과 오디오 트랙 확인 중")}</p>}
      {media && <div className="word-asr-options">
        <label>{t("오디오 트랙")}<select disabled={busy} value={track} onChange={e => { reset(); setTrack(Number(e.target.value)); }}>
          {media.audioTracks.map(item => <option key={item.index} value={item.index}>{item.label}</option>)}
        </select></label>
        <label>{t("로컬 모델")} · CPU<select disabled={busy} value={model} onChange={e => {
          reset(); setModel(e.target.value);
          if (!languages(e.target.value).includes(language)) setLanguage("auto");
        }}>
          {models.map(name => <option key={name} value={name}>{modelLabel(name)}</option>)}
        </select></label>
        <label>{t("음성 언어")}<select disabled={busy} value={language} onChange={e => { reset(); setLanguage(e.target.value); }}>
          <option value="auto">{t("자동 감지")}</option>
          {languages(model).map(code => <option key={code} value={code}>{languageName(code, locale)}</option>)}
        </select></label>
      </div>}
      {!!media && !!project.vocabulary?.length && <p className="muted">{t("프로젝트 용어 사전은 Whisper에만 적용됩니다.")}</p>}
      {busy && <div role="status">
        <p>{t(job?.status === "running" && job.stage !== "running" ? job.stage : "선택한 구간을 재전사하는 중")}</p>
        <progress value={job?.progress || undefined} max={1} />
      </div>}
      {error && <p role="alert" className="error-box">{t(error)}</p>}
      {candidate && range && <>
        <div className="word-asr-after" role="status">
          <strong>{t("재전사 후보")}</strong>
          <p>{caption.text.slice(0, range.from)}<mark>{candidate.text}</mark>{caption.text.slice(range.to)}</p>
        </div>
        {candidate.warnings.map((warning, index) => <p className="info-box" key={index}>{t(warning)}</p>)}
        <details>
          <summary>{t("단어 시간 비교")}</summary>
          <div className="word-asr-timings">
            <Timings title={t("기존 문구")} words={caption.words!.slice(first, last + 1)} />
            <Timings title={t("재전사 후보")} words={candidate.replacement} />
          </div>
        </details>
        <audio controls preload="metadata" src={candidate.originalUrl} aria-label={t("선택 구간 원음 듣기")} />
        <p className="muted">{t("적용하면 선택한 문구와 단어 시간만 바뀝니다. 실행 취소할 수 있습니다.")}</p>
      </>}
      <div className="dialog-actions">
        <button onClick={close}>{t(busy ? "취소" : "결과를 적용하지 않고 닫기")}</button>
        {!busy && !candidate && <button className="primary" onClick={run} disabled={!media}>{t("재전사 시작")}</button>}
        {candidate && <button className="primary" onClick={accept}>{t("선택 문구 교체")}</button>}
      </div>
    </div>
  </Dialog>;
}
