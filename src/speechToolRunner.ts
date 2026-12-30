import { request } from "./api";
import { parseSpeechToolJob, type SpeechToolJob, type SpeechToolKind } from "./speechTools";

export const JOBS = "/api/speech-tools/jobs";
export const INVALID = "음성 보완 요청을 확인할 수 없습니다.";

async function discard(id: string): Promise<void> {
  try {
    await request(`${JOBS}/${id}/cancel`, { method: "POST" });
    await request(`${JOBS}/${id}`, { method: "DELETE" });
  } catch { /* A stopped backend or an already-discarded operation needs no retry. */ }
}

/** UI-owned jobs stay isolated from late POST/poll completions and replacement sources. */
export class SpeechToolRunner {
  private generation = 0;
  private id: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  cancel() {
    this.generation++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.controller?.abort(); this.controller = null;
    const id = this.id; this.id = null;
    if (id) void discard(id);
  }
  async start(kind: SpeechToolKind, payload: Record<string, unknown>, onJob: (job: SpeechToolJob) => void,
    onComplete: (job: SpeechToolJob) => void, onError: (error: Error) => void): Promise<void> {
    this.cancel();
    const generation = this.generation;
    try {
      // Do not abort POST: a late response still supplies the exact owned job to cancel.
      const created = await request<{ id: string }>(JOBS, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, ...payload }) });
      if (!created || !/^[a-f0-9]{32}$/u.test(created.id)) throw new Error(INVALID);
      if (generation !== this.generation) { void discard(created.id); return; }
      this.id = created.id;
      onJob({ id: created.id, kind, status: "queued", stage: "queued", progress: 0 });
      const poll = async () => {
        if (generation !== this.generation) return;
        const controller = new AbortController(); this.controller = controller;
        try {
          const job = parseSpeechToolJob(await request<unknown>(`${JOBS}/${created.id}`, { signal: controller.signal }), kind);
          if (generation !== this.generation) return;
          if (job.id !== created.id) throw new Error(INVALID);
          onJob(job);
          if (job.status === "completed") onComplete(job);
          else if (job.status === "failed") onError(new Error(job.error || INVALID));
          else if (job.status === "queued" || job.status === "running") this.timer = setTimeout(() => { void poll(); }, 600);
        } catch (error) {
          if (generation === this.generation) onError(error instanceof Error ? error : new Error(INVALID));
        } finally { if (this.controller === controller) this.controller = null; }
      };
      await poll();
    } catch (error) {
      if (generation === this.generation) onError(error instanceof Error ? error : new Error(INVALID));
    }
  }
}

export type PreparationState = "loading" | "ready" | "failed";
type Prepared = {
  key: string;
  owner: SpeechToolRunner;
  started: Promise<void>;
  last?: SpeechToolJob;
  error?: Error;
  update: (job: SpeechToolJob) => void;
  fail: (error: Error) => void;
};

/** Keep at most the current comparison and one explicitly requested next job.
 * The pending job has no project or edit callback. It is adopted only after
 * generating the same request from the new project snapshot. */
export class ReviewRunner {
  private active = new SpeechToolRunner();
  private next: Prepared | null = null;

  cancelPreparation() {
    this.next?.owner.cancel();
    this.next = null;
  }

  cancel(keepPreparation = false) {
    this.active.cancel();
    if (!keepPreparation) this.cancelPreparation();
  }

  prepare(payload: Record<string, unknown>, notify: (state: PreparationState) => void) {
    const key = JSON.stringify(payload);
    if (this.next?.key === key) return this.next.started;
    this.cancelPreparation();
    const slot: Prepared = {
      key, owner: new SpeechToolRunner(), started: Promise.resolve(),
      update(job) {
        slot.last = job;
        if (job.status === "completed") notify("ready");
        if (job.status === "cancelled") notify("failed");
      },
      fail(error) {
        slot.error = error;
        notify("failed");
      },
    };
    this.next = slot;
    slot.started = slot.owner.start("overlap-recovery", payload, job => slot.update(job),
      () => {}, error => slot.fail(error));
    return slot.started;
  }

  async start(...args: Parameters<SpeechToolRunner["start"]>) {
    const [kind, payload, onJob, onComplete, onError] = args;
    const slot = this.next;
    if (!slot || kind !== "overlap-recovery" || slot.key !== JSON.stringify(payload)) {
      this.cancelPreparation();
      return this.active.start(...args);
    }

    this.active.cancel();
    this.active = slot.owner;
    this.next = null;
    slot.update = job => {
      onJob(job);
      if (job.status === "completed") onComplete(job);
    };
    slot.fail = onError;
    // A pending POST or poll uses the new callbacks. A job already observed
    // replays its latest status once, including errors from a failed poll.
    try {
      if (slot.last) slot.update(slot.last);
      if (slot.error) onError(slot.error);
    } catch (error) {
      onError(error instanceof Error ? error : new Error(INVALID));
    }
    return slot.started;
  }
}
