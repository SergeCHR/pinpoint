import type { Snip } from '@pinpoint/shared';

/** How long after its last wait_for_batch call an agent still counts as watching: long enough to cover fixing a batch. */
export const ACTIVE_MS = 10 * 60 * 1000;

type Waiter = (batchId: string) => void;

/**
 * Hands batches the user sends to agents blocked in wait_for_batch. An agent watches from its first
 * wait until it cancels one or stays away for ACTIVE_MS; a send while it's busy fixing the last batch
 * waits for its next call.
 */
export class Watch {
  private waiters = new Set<Waiter>();
  private pending: string | undefined;
  private lastSeen = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private shown = false;
  /** What each snip looked like when an agent last received it, by batch, so a re-send can say what's new. */
  private delivered = new Map<string, Map<string, string>>();

  constructor(
    private onChange: (watching: boolean) => void = () => {},
    private now = () => Date.now(),
  ) {}

  get watching(): boolean {
    return this.waiters.size > 0 || this.now() - this.lastSeen < ACTIVE_MS;
  }

  /** The user pressed Send. Returns whether an agent receives the batch. */
  sent(batchId: string): boolean {
    if (!this.watching) return false;
    if (!this.waiters.size) {
      this.pending = batchId;
      return true;
    }
    const waiters = [...this.waiters];
    this.waiters.clear();
    for (const w of waiters) w(batchId);
    return true;
  }

  /** Resolves with the id of the next batch the user sends, or undefined on timeout or abort. */
  wait(timeoutMs: number, signal?: AbortSignal): Promise<string | undefined> {
    this.lastSeen = this.now();
    if (this.pending) {
      const id = this.pending;
      this.pending = undefined;
      this.changed();
      return Promise.resolve(id);
    }
    return new Promise((resolve) => {
      const done = (id: string | undefined, stopped = false) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.waiters.delete(waiter);
        // A cancelled wait means the agent stopped watching; anything else keeps it watching for a while.
        this.lastSeen = stopped && !this.waiters.size ? 0 : this.now();
        if (stopped && !this.waiters.size) this.pending = undefined;
        this.changed();
        resolve(id);
      };
      const waiter: Waiter = (id) => done(id);
      const abort = () => done(undefined, true);
      const timer = setTimeout(() => done(undefined), timeoutMs);
      if (signal?.aborted) return done(undefined, true);
      signal?.addEventListener('abort', abort);
      this.waiters.add(waiter);
      this.changed();
    });
  }

  /** Records which snips an agent received; returns those it already had, unchanged, from an earlier send. */
  deliver(batchId: string, snips: Snip[]): Snip[] {
    const before = this.delivered.get(batchId);
    const now = new Map(snips.map((s) => [s.id, fingerprint(s)]));
    this.delivered.set(batchId, now);
    return before ? snips.filter((s) => before.get(s.id) === now.get(s.id)) : [];
  }

  stop() {
    clearTimeout(this.timer);
  }

  private changed() {
    const watching = this.watching;
    clearTimeout(this.timer);
    if (watching && !this.waiters.size) {
      this.timer = setTimeout(() => this.changed(), Math.max(0, this.lastSeen + ACTIVE_MS - this.now()) + 10);
    }
    if (!watching) this.pending = undefined;
    if (watching === this.shown) return;
    this.shown = watching;
    this.onChange(watching);
  }
}

const fingerprint = (s: Snip) => JSON.stringify([s.note, s.ink ?? []]);
