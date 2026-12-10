import { browser, type Browser } from 'wxt/browser';
import type { Batch, ElementCapture, InkMark, RawFrame, Rect, Snip, SourceLocation } from '@pinpoint/shared';

/** One place in code that may have produced an element, nearest first. */
export interface SourceCandidate {
  frame?: RawFrame;
  /** Already known without source maps (React <= 18 `_debugSource`). */
  source?: SourceLocation;
}

export interface FiberInfo {
  components: string[];
  candidates: SourceCandidate[];
}

/** A snip as the content script builds it; the background owns `screenshot.path` and resolved sources. */
export type SnipDraft = Omit<Snip, 'tabId'>;

export interface CaptureRequest {
  /** Viewport CSS px. */
  crop: Rect;
  viewport: { width: number; height: number };
}

export interface CaptureResult {
  png: string;
  thumb: string;
}

export interface TrayPos {
  /** Centre of the tray as a fraction of the viewport. */
  x: number;
  y: number;
  collapsed: boolean;
}

export interface UiState {
  batch: Batch;
  thumbs: Record<string, string>;
  daemon: boolean;
  /** An agent is waiting in wait_for_batch: Send hands it the batch. */
  watching: boolean;
}

/** content -> background */
export type ToBackground =
  | { t: 'state' }
  | { t: 'reserve' }
  | { t: 'capture'; req: CaptureRequest }
  | { t: 'snip:add'; snip: SnipDraft; png: string; thumb: string; fibers: (FiberInfo | undefined)[] }
  | { t: 'snip:note'; id: string; note: string }
  | { t: 'snip:ink'; id: string; ink: InkMark[] }
  /** The full-size screenshot as base64 PNG, for the viewer. */
  | { t: 'snip:image'; id: string }
  | { t: 'snip:delete'; id: string }
  | { t: 'batch:message'; message: string }
  | { t: 'batch:new' }
  | { t: 'batch:send' }
  | { t: 'tray:get' }
  | { t: 'tray:set'; pos: TrayPos }
  /** Open the install instructions in a new tab. */
  | { t: 'help' }
  | { t: 'close' };

export interface SendResult {
  markdown: string;
  /** Set when the daemon is down and the batch is a single snip: copy the image itself. */
  png?: string;
  error?: string;
  /** The markdown was copied, but with something the user should know (screenshots not saved). */
  warning?: string;
  /** A watching agent received the batch. */
  toAgent?: boolean;
}

/** background -> content */
export type ToContent =
  | { t: 'activate' }
  | { t: 'deactivate' }
  | { t: 'state'; state: UiState }
  | { t: 'live:inspect'; selector: string }
  | { t: 'live:prepare'; selector?: string; region?: Rect }
  | { t: 'live:done' };

export interface LivePrepared {
  req: CaptureRequest;
  truncated: boolean;
}

export type LiveInspectResult = ElementCapture;

/** Chrome can't return promises from onMessage listeners, so both sides reply through sendResponse with this. */
export type Envelope<T> = { ok: true; result: T } | { ok: false; error: string };

export function listen<M>(handler: (msg: M, sender: Browser.runtime.MessageSender) => Promise<unknown> | undefined) {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    const p = handler(msg as M, sender);
    if (!p) return false;
    p.then(
      (result) => sendResponse({ ok: true, result } satisfies Envelope<unknown>),
      (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Envelope<unknown>),
    );
    return true;
  });
}

export async function toBackground<T = unknown>(msg: ToBackground): Promise<T> {
  const res = (await browser.runtime.sendMessage(msg)) as Envelope<T> | undefined;
  if (!res) throw new Error('pinpoint background did not answer');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}
