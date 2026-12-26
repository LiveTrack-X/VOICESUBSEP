import type { Project } from "./domain";
import { readView, type ReviewView } from "./reviewWorkflow";

// Keep navigation out of project JSON, history and the autosave budget.
export const POSITION_KEY = "voicesubsep.review-positions.v1";
type Position = { project: string; media: string; caption: string; view?: ReviewView };
type StorageLike = Pick<Storage, "getItem" | "setItem">;
function recent(storage: StorageLike): Position[] {
  const raw = storage.getItem(POSITION_KEY);
  if (!raw || raw.length > 32768) return [];
  try {
    const rows = JSON.parse(raw);
    return Array.isArray(rows) ? rows.filter(r => r && typeof r.project === "string" &&
      typeof r.media === "string" && typeof r.caption === "string").slice(0, 25) : [];
  } catch { return []; }
}

export function rememberPosition(p: Project, id: string, store?: StorageLike, view?: ReviewView) {
  try {
    const storage = store ?? localStorage;
    const entries = recent(storage);
    const entry = { project: p.id, media: p.mediaIdentity?.sha256 ?? "", caption: id, view:readView(view) };
    if (entries[0]?.project === p.id && entries[0].media === entry.media && entries[0].caption === id &&
      (!view || JSON.stringify(entries[0].view)===JSON.stringify(entry.view))) return true;
    const list = [entry, ...entries.filter(r => r.project !== p.id)].slice(0, 25);
    let raw = JSON.stringify(list);
    while (raw.length > 32768 && list.length>1) { list.pop(); raw=JSON.stringify(list); }
    if (raw.length > 32768) return false;
    storage.setItem(POSITION_KEY, raw);
    return true;
  } catch { return false; }
}

export function resumeView(p: Project, store?:StorageLike) {
  try {
    const entry=recent(store??localStorage).find(r=>r.project===p.id && r.media===(p.mediaIdentity?.sha256??""));
    return readView(entry?.view);
  } catch { return undefined; }
}

export function resumeCaption(p: Project, store?: StorageLike) {
  try {
    const row = recent(store ?? localStorage).find(item => item.project === p.id &&
      item.media === (p.mediaIdentity?.sha256 ?? ""));
    return row && p.captions.find(c => c.id === row.caption);
  } catch { return undefined; }
}
