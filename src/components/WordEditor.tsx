import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { AudioLines, ChevronLeft, ChevronRight, FileText, Highlighter, Play, Repeat2, Scissors, Search, Square, Subtitles, Undo2 } from "lucide-react";
import { formatTime, type Caption, type Project } from "../domain";
import { applyCaptionSplit } from "../captionRestructure";
import { normalizeCuts, projectForEditedExport } from "../cuts";
import { useI18n } from "../i18n";
import type { MediaSource } from "../mediaSource";
import { useMediaClock } from "../useMediaClock";
import { activeWord } from "../captionPlayback";
import { useCaptionVirtualList } from "../useCaptionVirtualList";
import { ContextMenu } from "./TimelineContextMenu";
import { timelineMenuAnchor, type TimelineMenuAnchor } from "../timelineContext";
import { correctWord, deleteWord, retimeWord } from "../wordTiming";
import { wordSelection } from "../wordRetranscription";
import { buildTranscript, excludedRanks, planPhraseCut, selectedPhrase, type Token } from "../wordEditing";
import { CaptionSplitDialog } from "./CaptionRestructureDialog";
import { Dialog } from "./Dialog";
import { WordWaveform } from "./WordWaveform";
import { WordRetranscribeDialog } from "./WordRetranscribeDialog";
import "./word-editor.css";

const modes = [
  ["captions", "자막", Subtitles], ["words", "단어", AudioLines], ["script", "대본", FileText],
] as const;
export type EditorMode = typeof modes[number][0];
export function EditorModes({ mode, onChange }: { mode: EditorMode; onChange: (mode: EditorMode) => void }) {
  const { t } = useI18n();
  return <div className="editor-modes" role="group" aria-label={t("편집 화면")}>
    {modes.map(([key, label, Icon]) => <button key={key} aria-pressed={mode === key}
      onClick={() => onChange(key)}><Icon size={14}/>{t(label)}</button>)}
  </div>;
}

type Props = {
  mode: Exclude<EditorMode, "captions">;
  project: Project;
  file: MediaSource | null;
  update: (fn: (project: Project) => Project) => void;
  selected: string | null;
  setSelected: (id: string) => void;
  reveal: { id: string } | null;
  time: number;
  playing: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  repeating: boolean;
  stopRange: () => void;
  seek: (position: number) => void;
  playRange: (start: number, end: number, repeat?: boolean) => void;
  playEdited: (start: number) => void;
  highlight: boolean;
  setHighlight: (active: boolean) => void;
  editCaption: () => void;
  onError: (message: string) => void;
};

type Point = { id: string; index: number };
function point(word: Token): Point { return { id: word.caption.id, index: word.index }; }
type CutPlan = ReturnType<typeof planPhraseCut> & { source: Project };

// Keep frequent playback updates out of virtual list measurements.
function RowClock({ videoRef, time, playing, children, unchanged }: Pick<Props, "videoRef" | "time" | "playing"> & {
  children: (time: number) => ReactNode;
  unchanged: (from:number,to:number) => boolean;
}) {
  return children(useMediaClock(videoRef, time, playing, unchanged));
}

const WordLine = memo(function WordLine({ words, low, high, current, excluded, focus }: {
  words: Token[]; low: number; high: number; current?: number; excluded: Set<number>; focus: number;
}) {
  const { t } = useI18n();
  return <div className="word-line">{words.map(word => {
    const hint = word.suggestion === "repeat" ? t("반복어 후보") : word.suggestion ? t("추임새 후보") : "";
    return <button key={word.index} aria-haspopup="menu" data-rank={word.rank} tabIndex={word.rank === focus ? 0 : -1}
      data-excluded={excluded.has(word.rank) || undefined} data-suggestion={word.suggestion ?? undefined}
      aria-pressed={word.rank >= low && word.rank <= high} aria-current={current === word.rank ? "time" : undefined}
      title={[formatTime(word.start) + " – " + formatTime(word.end), hint].filter(Boolean).join(" · ")}>
      {word.text}</button>;
  })}</div>;
});

function Correction({ word, submit }: { word: Token; submit: (text: string) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(word.text);
  const composing = useRef(false);
  return <form className="word-correction" onSubmit={e => {
    e.preventDefault();
    if (!composing.current) submit(draft);
  }}>
    <input value={draft} aria-label={t("단어 교정")} onChange={e => setDraft(e.target.value)} maxLength={1000}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={e => { if (e.key === "Escape") setDraft(word.text); }}/>
    <button disabled={!draft.trim() || draft.trim() === word.text}>{t("교정 적용")}</button>
  </form>;
}

export function WordEditor(props: Props) {
  const { t } = useI18n();
  if (!props.project.captions.length) return <section className="caption-editor word-editor"><p className="word-empty">{t("분석한 자막을 열어 단어를 편집하세요.")}</p></section>;
  return <TranscriptEditor {...props}/>;
}

function TranscriptEditor({ mode, project, update, selected, setSelected, reveal, time, videoRef, playing,
  file, repeating, seek, playRange, stopRange, playEdited, highlight, setHighlight, editCaption, onError }: Props) {
  const { t, locale } = useI18n();
  const doc = useMemo(() => buildTranscript(project.captions), [project.captions]);
  const ids = useMemo(() => doc.rows.map(row => row.caption.id), [doc]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const virtual = useCaptionVirtualList(ids, project.id, "compact", focusedId, setFocusedId, mode + locale);
  const content = virtual.listRef;
  const index = virtual.layout.indexById;
  const [selection, setSelection] = useState<{ anchor: Point; focus: Point }>();
  const [query, setQuery] = useState("");
  const [context, setContext] = useState<{ word: Token; anchor: TimelineMenuAnchor } | null>(null);
  const [deleting, setDeleting] = useState<Token | null>(null);
  function openMenu(word: Token, anchor: TimelineMenuAnchor) {
    stopRange();
    choose(word, word, false);
    setContext({ word, anchor });
  }
  const [modal, setModal] = useState<"asr" | "split" | CutPlan | null>(null);
  const drag = useRef<{ anchor: Token; id: number; listen: boolean; x: number; y: number } | null>(null);
  const autoScroll = useRef(0);
  const script = mode === "script";

  const rowIndex = index.get(selected ?? "") ?? 0;
  const row = doc.rows[rowIndex]!;
  const nearby = !script ? doc.rows.slice(Math.max(0,rowIndex-1),rowIndex+5) : [];
  const inRow = selection && selection.focus.id === row?.caption.id;
  const focus = (inRow ? row?.words[selection.focus.index] : null) ?? row?.words[0];
  const anchor = focus && inRow
    && (script || selection.anchor.id === selection.focus.id)
    ? doc.rows[index.get(selection.anchor.id) ?? -1]?.words[selection.anchor.index] ?? focus : focus;
  const phrase = useMemo(() => anchor && focus ? selectedPhrase(doc, anchor, focus) : null, [doc, anchor, focus]);
  const low = Math.min(anchor?.rank ?? -1, focus?.rank ?? -1);
  const high = Math.max(anchor?.rank ?? -1, focus?.rank ?? -1);
  const cuts = useMemo(() => normalizeCuts(project.cuts ?? [], project.duration), [project.cuts, project.duration]);
  const edited = useMemo(() => {
    if (script || !row || !cuts.some(c => c.start < row.caption.end && c.end > row.caption.start)) return null;
    return projectForEditedExport({ ...project, captions: [row.caption], notes: [] });
  }, [row, project, script, cuts]);
  const excluded = useMemo(() => excludedRanks(doc.tokens, cuts), [doc, cuts]);
  const single = phrase && phrase.first.caption === phrase.last.caption;
  const canAsr = useMemo(() => single && file && project.mediaIdentity && phrase.end <= project.duration
    && wordSelection(phrase.first.caption, phrase.first.index, phrase.last.index), [single, file, project.mediaIdentity, project.duration, phrase]);
  const candidates = useMemo(() => doc.tokens.filter(w => w.suggestion && !excluded.has(w.rank)), [doc, excluded]);
  const matches = useMemo(() => {
    const key = query.trim().toLocaleLowerCase();
    return key ? doc.tokens.filter(w => w.text.toLocaleLowerCase().includes(key)) : [];
  }, [doc, query]);

  useEffect(() => {
    if (!row || reveal?.id !== row.caption.id) return;
    const target = row.words.find(w => time >= w.start && time < w.end) ?? row.words[0];
    if (target) setSelection({ anchor: point(target), focus: point(target) });
  }, [reveal]);
  useLayoutEffect(() => {
    const list = content.current;
    if (!list || drag.current) return;
    if (!script) { list.scrollTop = 0; return; }
    const top = virtual.layout.offsets[rowIndex]!;
    const bottom = virtual.layout.offsets[rowIndex + 1]!;
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) virtual.revealIndex(rowIndex);
  }, [rowIndex, script, reveal]);
  useLayoutEffect(() => {
    if (drag.current || !focus) return;
    // A jump to an unmeasured, wrapped row may change its estimated height.
    // Reveal the actual token once it mounts without recentering on wheel scroll.
    const list = content.current;
    if (!list) return;
    const frame = requestAnimationFrame(() => {
      const word = list.querySelector<HTMLElement>(`[data-rank="${focus.rank}"]`);
      if (!word || drag.current) return;
      const viewport = list.getBoundingClientRect(), bounds = word.getBoundingClientRect();
      if (bounds.top < viewport.top) list.scrollTop += bounds.top - viewport.top;
      else if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, script, reveal]);
  useEffect(() => {
    if (!script && selection && selection.anchor.id !== selection.focus.id)
      setSelection({ anchor: selection.focus, focus: selection.focus });
  }, [script]);
  useEffect(() => () => { drag.current = null; cancelAnimationFrame(autoScroll.current); }, [doc, script]);

  const matchingCut = phrase && project.cuts?.find(c => c.start === phrase.start && c.end === phrase.end);
  const covered = phrase && cuts.some(c => c.start <= phrase.start && c.end >= phrase.end);
  function run(change: (p: Project) => Project) {
    try {
      update(p => {
        if (p !== project) throw new Error("자막이 변경되었습니다. 다시 열어주세요.");
        return change(p);
      });
      setModal(null);
    } catch (error) { setModal(null); onError(t((error as Error).message)); }
  }
  const currentCaption = row.caption;
  function changeWord(fn: (caption: Caption) => Caption) {
    stopRange();
    run(p => {
      const next = fn(currentCaption);
      if (p.cuts?.length && next.text === currentCaption.text && projectForEditedExport({ ...p, captions: [next], notes: [] }).issues.length)
        throw new Error("다른 단어나 시간 정보가 없는 자막이 잘립니다. 범위를 조정하세요.");
      return { ...p, captions: p.captions.map(c => c === currentCaption ? next : c) };
    });
  }
  function choose(word: Token, start = word, move = true) {
    setSelection({ anchor: point(start), focus: point(word) });
    setSelected(word.caption.id);
    if (move) { stopRange(); seek(word.start); }
  }
  function goTo(i: number) {
    const next = doc.rows[i];
    if (!next) return;
    if (next.words[0]) choose(next.words[0]);
    else { stopRange(); setSelected(next.caption.id); setSelection(undefined); seek(next.caption.start); }
  }
  function findNext(words: Token[]) {
    const match = words.find(w => w.rank > high) ?? words[0];
    if (match) choose(match);
  }
  function exclude() {
    if (!phrase) return;
    stopRange();
    try { setModal({ ...planPhraseCut(project, doc, phrase), source: project }); }
    catch (error) { onError(t((error as Error).message)); }
  }
  function tokenAt(node: Element | null) {
    const button = node?.closest<HTMLElement>("[data-rank]");
    return button && content.current?.contains(button) ? doc.tokens[Number(button.dataset.rank)] : undefined;
  }
  function extendDrag() {
    const gesture = drag.current, list = content.current;
    if (!gesture || !list) return;
    const bounds = list.getBoundingClientRect();
    const y = Math.min(bounds.bottom - 2, Math.max(bounds.top + 2, gesture.y));
    const word = tokenAt(document.elementFromPoint(gesture.x, y));
    if (word && word !== focus) {
      gesture.listen = false;
      choose(word, gesture.anchor, false);
    }
    const step = y < bounds.top + 16 ? -10 : y > bounds.bottom - 16 ? 10 : 0;
    if (!step) return;
    const before = list.scrollTop;
    list.scrollTop += step;
    if (list.scrollTop !== before) autoScroll.current = requestAnimationFrame(extendDrag);
  }
  return <section className={`caption-editor word-editor ${script ? "script-mode" : "words-mode"}`} aria-label={t(script ? "대본 편집" : "단어 편집")}>
    <div className="word-bar">
      <button disabled={!rowIndex} aria-label={t("이전")} onClick={() => goTo(rowIndex - 1)}><ChevronLeft size={15}/></button>
      {script
        ? <button className="word-count" title={t("선택한 자막으로 이동")} onClick={() => virtual.revealIndex(rowIndex)}>
          {rowIndex + 1} / {doc.rows.length}</button>
        : <span className="word-count">{rowIndex + 1} / {doc.rows.length}</span>}
      <button disabled={rowIndex + 1 >= doc.rows.length} aria-label={t("다음")} onClick={() => goTo(rowIndex + 1)}><ChevronRight size={15}/></button>
      <form className="word-search" onSubmit={e => { e.preventDefault(); findNext(matches); }}>
        <input aria-label={t("단어 찾기")} placeholder={t("단어 찾기")} value={query} onChange={e => setQuery(e.target.value)}/>
        <button aria-label={t("다음 검색 결과")} disabled={!matches.length}><Search size={14}/>{query && matches.length}</button>
      </form>
      <button disabled={!candidates.length} title={t("다음 추임새·반복어 후보")} onClick={() => findNext(candidates)}>
        {t("추임새·반복")} {candidates.length}</button>
      <button aria-pressed={highlight} title={t("재생 단어 강조")} aria-label={t("재생 단어 강조")} onClick={() => setHighlight(!highlight)}><Highlighter size={15}/></button>
    </div>
    <div className="word-content" ref={content}
      onFocusCapture={virtual.onFocusCapture} onBlurCapture={virtual.onBlurCapture}
      onContextMenu={e => {
        const trigger = e.target as HTMLElement;
        const word = tokenAt(trigger);
        if (!word) return;
        e.preventDefault();
        openMenu(word, timelineMenuAnchor(trigger, e));
      }}
      onPointerDown={e => {
        const word = tokenAt(e.target as Element);
        if (!word || e.button !== 0 || e.pointerType === "touch") return;
        const start = e.shiftKey && anchor ? anchor : word;
        drag.current = { id: e.pointerId, anchor: start, listen: !e.shiftKey, x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
        choose(word, start);
      }}
      onPointerMove={e => {
        if (drag.current?.id !== e.pointerId) return;
        drag.current.x = e.clientX;
        drag.current.y = e.clientY;
        cancelAnimationFrame(autoScroll.current);
        extendDrag();
      }}
      onPointerUp={e => {
        const word = tokenAt(document.elementFromPoint(e.clientX, e.clientY));
        const gesture = drag.current;
        drag.current = null;
        if (file && gesture?.id === e.pointerId && gesture.listen && word === gesture.anchor) playRange(word.start, word.end);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onClick={e => {
        const word = tokenAt(e.target as Element);
        if (word) {
          choose(word, e.shiftKey && anchor ? anchor : word);
          if (file && !e.shiftKey) playRange(word.start, word.end);
        }
      }}
      onKeyDown={e => {
        const word = tokenAt(e.target as Element);
        if (!word || e.altKey || e.metaKey || e.ctrlKey) return;
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault(); e.stopPropagation();
          openMenu(word, timelineMenuAnchor(e.target as HTMLElement));
          return;
        }
        if (e.code === "Space" && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat && file && phrase) playRange(phrase.start, phrase.end);
          return;
        }
        if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        const next = doc.tokens[word.rank + (e.key === "ArrowRight" ? 1 : -1)];
        if (!next) return;
        choose(next, e.shiftKey && anchor && (script || next.row === word.row) ? anchor : next);
        const root = e.currentTarget;
        requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-rank="${next.rank}"]`)?.focus());
      }}>
      <div className="word-rows" role="list" style={script ? { height: virtual.layout.total } : undefined}>
      <RowClock videoRef={videoRef} time={time} playing={playing}
        unchanged={(a,b)=>(script ? virtual.indexes : [rowIndex]).every(i=>{
          const words=doc.rows[i]!.words;
          return activeWord(words,a)===activeWord(words,b);
        })}>{now => (script ? virtual.indexes : [rowIndex]).map(i => {
        const { caption, words } = doc.rows[i]!;
        const speaker = project.speakers.find(s => s.id === caption.speakerId);
        return <div className="word-row" key={caption.id} data-current-row={caption === row.caption || undefined}
          data-caption-id={caption.id} role="listitem" aria-posinset={i + 1} aria-setsize={doc.rows.length}
          ref={script ? virtual.rowRef(caption.id) : undefined}
          style={script ? { transform: `translateY(${virtual.layout.offsets[i]}px)` } : undefined}>
          <button className="word-speaker" onClick={() => goTo(i)}>
            <i style={{ backgroundColor: speaker?.color ?? "var(--muted)" }}/>{speaker?.name || t("미배정")}
            <time>{formatTime(caption.start)}</time>
          </button>
          {words.length ? <WordLine words={words} low={low} high={high} focus={focus?.rank ?? -1}
            current={activeWord(words, now)?.rank} excluded={excluded}/> :
            <button className="word-unaligned" onClick={() => goTo(i)}>{caption.text}</button>}
        </div>;
      })}</RowClock>
      </div>
    </div>
    <div className="word-detail">
      {!phrase ? <div className="word-fallback">
        <span>{t("단어 시간이 없거나 문구와 맞지 않습니다.")}</span>
        <button disabled={!file} onClick={() => playRange(row.caption.start, row.caption.end)}><Play size={14}/>{t("자막 듣기")}</button>
        <button onClick={editCaption}>{t("자막 편집")}</button>
      </div> : <>
        {!script && single && <WordWaveform caption={row.caption} file={file} time={time} videoRef={videoRef} playing={playing}
          first={phrase.first.index} last={phrase.last.index}
          onRetime={(i, start, end) => changeWord(c => retimeWord(c, i, start, end))} onSeek={seek}/>}
        <div className="word-summary">
          {low === high && phrase.first.suggestion && <span className="word-hint">
            {t(phrase.first.suggestion === "repeat" ? "반복어 후보" : "추임새 후보")}
          </span>}
          {low === high ? <Correction key={`${row.caption.id}-${low}-${phrase.first.text}`} word={phrase.first}
            submit={text => changeWord(c => correctWord(c, phrase.first.index, text))}/> :
            <strong title={phrase.text}>{phrase.text}</strong>}
          <span>{t("{count}단어", { count: high - low + 1 })} · {(phrase.end - phrase.start).toFixed(2)}s</span>
          {script && <time>{formatTime(phrase.start)} – {formatTime(phrase.end)}</time>}
        </div>
        <div className="word-actions" role="group" aria-label={t("선택 구간 편집")}>
          <div className="word-listen">
            <button className="word-play" disabled={!file} onClick={() => playRange(phrase.start, phrase.end)}><Play size={14}/>{t("선택 듣기")}</button>
            <button disabled={!file} aria-pressed={repeating} onClick={() => repeating ? stopRange() : playRange(phrase.start, phrase.end, true)}>
              {repeating ? <Square size={13}/> : <Repeat2 size={15}/>}{t(repeating ? "반복 정지" : "반복")}</button>
          </div>
          {single && <>
            <button disabled={phrase.last.index === row.words.length - 1} onClick={() => { stopRange(); setModal("split"); }}>
              <Scissors size={14}/>{t("뒤에서 나누기")}</button>
            <button disabled={!canAsr} title={t("원본을 연결하고 한 자막에서 0.1~30초를 선택하세요.")} onClick={() => { stopRange(); setModal("asr"); }}>
              <AudioLines size={15}/>{t("다시 인식")}</button>
          </>}
          {matchingCut ? <button onClick={() => run(p => ({ ...p, cuts: p.cuts?.filter(c => c.id !== matchingCut.id) }))}>
            <Undo2 size={14}/>{t("복원")}</button> :
            <button className="word-exclude" disabled={!!covered || !project.duration} onClick={exclude}>
              <Scissors size={14}/>{t("편집본에서 제외")}</button>}
          {!!project.cuts?.length && <button disabled={!file} onClick={() => playEdited(phrase.start)}>{t("편집본 듣기")}</button>}
        </div>
        <div className="word-guidance">{t("단어 우클릭으로 수정·삭제·컷 편집")} · {single
          ? <>{t("드래그 또는 Shift + 클릭으로 범위 선택 · ← → 단어 이동")} · Space {t("선택 듣기")}</>
          : t("여러 자막을 선택했습니다. 나누기와 다시 인식은 한 자막 안에서 사용할 수 있습니다.")}</div>
      </>}
    </div>
    {edited && <div className="word-output">
      <strong>{t("편집본 미리보기")}</strong>
      <span>{edited.issues.length ? t("컷 경계 검수가 필요한 자막은 편집본 미리보기에서 숨깁니다.")
        : edited.project.captions.map(c => c.text).join("  /  ") || t("자막 전체 제외")}</span>
    </div>}
    {!script && doc.rows.length > 1 && <div className="word-nearby">
      <RowClock videoRef={videoRef} time={time} playing={playing}
        unchanged={(a,b)=>nearby.every(({caption:c})=>(c.start<=a && a<c.end)===(c.start<=b && b<c.end))}>
        {clock=>nearby.map(({ caption }, i) => {
        if (caption === row.caption) return null;
        const number = Math.max(0, rowIndex - 1) + i;
        return <button key={caption.id} onClick={() => goTo(number)}
          aria-current={caption.start <= clock && clock < caption.end ? "time" : undefined}>
          {number < rowIndex ? <ChevronLeft size={14}/> : <ChevronRight size={14}/>}
          <time>{formatTime(caption.start)}</time><span>{caption.text}</span>
        </button>;
      })}</RowClock>
    </div>}
    {context && phrase && context.word === phrase.first && low === high &&
      <ContextMenu title={phrase.text} label="단어 편집" anchor={context.anchor} onClose={() => setContext(null)}>
        <button role="menuitem" onClick={() => {
          setContext(null);
          const input = content.current?.closest(".word-editor")?.querySelector<HTMLInputElement>(".word-correction input");
          input?.focus(); input?.select();
        }}>{t("단어 수정")}</button>
        <button role="menuitem" onClick={() => { setContext(null); setDeleting(phrase.first); }}>{t("자막에서 단어 삭제")}</button>
        {matchingCut ? <button role="menuitem" onClick={() => {
          setContext(null); run(p => ({ ...p, cuts: p.cuts?.filter(c => c.id !== matchingCut.id) }));
        }}>{t("복원")}</button> : <button role="menuitem" disabled={!!covered || !project.duration}
          onClick={() => { setContext(null); exclude(); }}>{t("편집본에서 제외")}</button>}
        <p className="timeline-context-hint">{formatTime(phrase.start)} – {formatTime(phrase.end)}<br/>
          {t("모든 트랙에서 이 시간을 건너뜁니다. 원본과 자막은 보존됩니다.")}</p>
      </ContextMenu>}
    {deleting && deleting === phrase?.first && <Dialog title={t("자막에서 단어 삭제")} onClose={() => setDeleting(null)}>
      <blockquote className="word-cut-preview">{deleting.text}</blockquote>
      <p>{t("자막 문구만 바뀝니다. 원본과 편집본의 재생 시간은 유지됩니다.")}</p>
      {row.words.length === 1 && <p>{t("마지막 단어를 지우면 빈 자막이 남습니다.")}</p>}
      <div className="dialog-actions"><button onClick={() => setDeleting(null)}>{t("취소")}</button>
        <button className="primary" onClick={() => {
          setDeleting(null);
          changeWord(c => deleteWord(c, deleting.index));
          const index = Math.max(0, Math.min(deleting.index, row.words.length - 2));
          const point = { id: row.caption.id, index };
          setSelection({ anchor: point, focus: point });
        }}>{t("삭제")}</button></div>
    </Dialog>}
    {modal === "split" && phrase && single && <CaptionSplitDialog caption={row.caption} mode="cursor" time={time}
      cursor={phrase.last.to} onClose={() => setModal(null)} onApply={plan => run(p => applyCaptionSplit(p, plan))}/>}
    {modal === "asr" && phrase && single && file && <WordRetranscribeDialog project={project} file={file}
      caption={row.caption} first={phrase.first.index} last={phrase.last.index} update={change => {
        update(change);
        setSelection({ anchor: point(phrase.first), focus: point(phrase.first) });
      }} onClose={() => setModal(null)}/>}
    {modal && typeof modal === "object" && phrase && <Dialog title={t("편집본에서 제외")} onClose={() => setModal(null)}>
      <p>{formatTime(phrase.start)} – {formatTime(phrase.end)} · {(phrase.end - phrase.start).toFixed(2)}s</p>
      <blockquote className="word-cut-preview">{phrase.text}</blockquote>
      <p>{t("모든 트랙에서 이 시간을 건너뜁니다. 원본과 자막은 보존됩니다.")}</p>
      {!!modal.extra.length && <div className="word-overlap" role="alert">
        <strong>{t("함께 제외되는 다른 대사 {count}개", { count: modal.extra.length })}</strong>
        {modal.extra.slice(0, 4).map(c => <p key={c.id}>{c.text}</p>)}
      </div>}
      <div className="dialog-actions">
        <button onClick={() => setModal(null)}>{t("취소")}</button>
        <button className="primary" disabled={project !== modal.source} onClick={() => run(() => modal.next)}>{t("이 구간 제외")}</button>
      </div>
    </Dialog>}
  </section>;
}
