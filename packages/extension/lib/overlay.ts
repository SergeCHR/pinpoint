import { type InkMark, SCHEMA_VERSION, type Rect, type Snip } from '@pinpoint/shared';
import { captureElement, captureMember, pageInfo, regionMembers } from './collect';
import { START_DAEMON } from './daemon';
import { h, kbd } from './dom';
import type { CaptureRequest, CaptureResult, FiberInfo, LivePrepared, SendResult, SnipDraft, TrayPos, UiState } from './messages';
import { toBackground } from './messages';
import { Freeze, HOVER_EVENTS, OWN_EVENTS } from './freeze';
import { clampToViewport, placeLabel } from './geometry';
import { icon } from './icons';
import { descriptor, resolveSelector } from './selector';
import { drawInk, fitBox, forgetShots, ident, inkSvg, loadShot } from './shots';
import { CSS, EASE } from './styles';
import { openViewer } from './viewer';

const DRAG_THRESHOLD = 4;
const CROP_PADDING = 24;
const BLOCKED_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'touchstart', 'touchend', 'dragstart'];

/** The screenshot preview waits this long on a row before showing, and lingers this long after the pointer leaves. */
const PEEK_DELAY = 220;
const PEEK_WIDTH = 236;
const SHOT = { width: 224, height: 150 };
/** How often an overlay showing "daemon not running" asks the background to try connecting again. */
const RETRY_MS = 3000;

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const samePage = (url: string) => {
  const a = new URL(url);
  return a.origin === location.origin && a.pathname === location.pathname && a.search === location.search;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isEditable = (el: Element | null) =>
  !!el && ((el as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

/** Fill `btn` with every label stacked in one grid cell, so swapping which one shows never changes its width. */
function stackedLabels(btn: HTMLButtonElement, labels: string[]): (label: string) => void {
  const spans = labels.map((l) => h('span', { textContent: l }));
  btn.classList.add('stacked');
  btn.replaceChildren(...spans);
  const show = (label: string) => spans.forEach((sp) => sp.classList.toggle('off', sp.textContent !== label));
  show(labels[0]!);
  return show;
}

/** Esc leaves a tray field (its change event saves it), so the picking keys work again. */
const blurOnEscape = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  (e.currentTarget as HTMLElement).blur();
};

/** A pressed-then-clicked button keeps focus, so Space would press it again: drop focus after mouse clicks. */
const blurAfterMouseClick = (e: MouseEvent) => {
  // The path, not e.target: a handler may have swapped the button's icon out from under the click.
  const btn = e.composedPath().find((n) => n instanceof HTMLButtonElement);
  if (btn && e.detail > 0) btn.blur();
};

/**
 * Play `el`'s `.enter` animation from the start; the class drops when it ends. A lasting entrance animation would
 * replay whenever anything display:nones the overlay for a frame (a top-layer re-raise, a page script).
 */
function enter(el: HTMLElement) {
  if (!el.classList.contains('enter')) return el.classList.add('enter');
  for (const a of el.getAnimations()) if (a instanceof CSSAnimation) a.currentTime = 0;
}

/** Assign only on change: rewriting an unchanged text or attribute still dirties the DOM and its observers. */
function update<T extends object, K extends keyof T>(el: T, key: K, value: T[K]) {
  if (el[key] !== value) el[key] = value;
}

/** Skip no-op writes so an idle frame doesn't invalidate style. */
function setStyle(el: HTMLElement, prop: 'transform' | 'translate' | 'width' | 'height', value: string) {
  if (el.style[prop] !== value) el.style[prop] = value;
}

/** Position and size with a transform, so moving a box never relayouts the page. */
function placeBox(el: HTMLElement, r: Rect) {
  setStyle(el, 'transform', `translate(${r.x}px, ${r.y}px)`);
  setStyle(el, 'width', `${r.width}px`);
  setStyle(el, 'height', `${r.height}px`);
}

function setHidden(el: HTMLElement, hidden: boolean) {
  if (el.hidden !== hidden) el.hidden = hidden;
}

function place(el: HTMLElement, r: { x: number; y: number; width?: number; height?: number }) {
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  if (r.width !== undefined) el.style.width = `${r.width}px`;
  if (r.height !== undefined) el.style.height = `${r.height}px`;
}

function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

const viewportRect = (): Rect => ({ x: 0, y: 0, width: innerWidth, height: innerHeight });
const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
const toViewport = (r: Rect): Rect => ({ ...r, x: r.x - scrollX, y: r.y - scrollY });
const toPage = (r: Rect): Rect => ({ ...r, x: r.x + scrollX, y: r.y + scrollY });
const domRect = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

type Target = { kind: 'element'; el: Element } | { kind: 'region'; rect: Rect };
type Mark = { r: Rect; n: number };

interface Pending {
  draft: SnipDraft;
  png: string;
  thumb: string;
  fibers: (FiberInfo | undefined)[];
  target: Target;
}

/** Ask the MAIN-world script for React info on a set of elements (see entrypoints/fiber.ts). */
function probeFibers(els: Element[]): (FiberInfo | undefined)[] {
  const token = Math.random().toString(36).slice(2);
  els.forEach((el, i) => el.setAttribute('data-pinpoint-probe', `${token}-${i}`));
  let result: Record<string, FiberInfo | undefined> = {};
  const onResult = (e: Event) => {
    try {
      result = JSON.parse((e as CustomEvent<string>).detail);
    } catch {
      // page tampered with the event
    }
  };
  document.addEventListener('pinpoint:probe-result', onResult, { once: true });
  document.dispatchEvent(new CustomEvent('pinpoint:probe', { detail: token }));
  document.removeEventListener('pinpoint:probe-result', onResult);
  els.forEach((el) => el.removeAttribute('data-pinpoint-probe'));
  return els.map((_, i) => result[`${token}-${i}`] ?? undefined);
}

export class Overlay {
  private host = document.createElement('pinpoint-root');
  private root = this.host.attachShadow({ mode: 'closed' });
  private layer = h('div', { class: 'layer' });
  private hoverBox = h('div', { class: 'hover' });
  private hoverLabel = h('div', { class: 'hover-label' });
  private dragBox = h('div', { class: 'drag' });
  private marks = h('div');
  /** Both live regions stay rendered: toggling display on a live region swallows its announcements. */
  private toastEl = h('div', { class: 'toast', role: 'status' });
  private alertEl = h('div', { class: 'toast error', role: 'alert' });
  private tray = h('div', { class: 'tray glass' });
  /** The collapsed tray, and the default: a vertical strip with the count, freeze, pause, copy, and a button to expand. */
  private pill = h('div', { class: 'pill glass' });
  private pillN = h('span', { class: 'n', ariaHidden: 'true' });
  private pillPause = h('button', { class: 'icon pause' });
  private pillFreeze = h('button', { class: 'icon freeze' }, icon('freeze'));
  private pillCopy = h('button', { class: 'icon' });
  private copyIcon = icon('copy');
  private sendIcon = icon('send');
  private expandBtn = h('button', { class: 'expand icon', title: 'Expand' }, icon('expand'));
  private noteBox = h('div', { class: 'note glass' });
  private noteText = h('textarea', { placeholder: 'What feels off?' });
  /** Mouse shortcut only; keyboard users reach the viewer through each row's zoom button. */
  private peek = h('div', { class: 'peek glass', ariaHidden: 'true' });
  private hidePeek = () => {};
  private closeViewer: (() => void) | null = null;

  private active = false;
  private paused = false;
  private freeze = new Freeze((a) => (a.effect as KeyframeEffect | null)?.target?.getRootNode() === this.root);
  /** The page element the pointer was last over, kept while it is over our UI: what Freeze holds as hovered. */
  private lastPageTarget: Element | null = null;
  private pointerOnPage = true;
  private passthrough = false;
  private state: UiState | undefined;
  private pos: TrayPos = { x: 1, y: 0.5, collapsed: true };

  private base: Element | null = null;
  private depth = 0;
  private down: { x: number; y: number } | null = null;
  private dragging = false;
  private pending: Pending | null = null;
  /** The snip being photographed: its mark must be in the shot before it becomes pending. */
  private shooting: { target: Target; n: number } | null = null;
  private busy = false;
  private markEls = new Map<string, Element | null>();
  /** The snip whose row (or preview) is under the pointer or focused: its page mark lights up. */
  private litHover: number | null = null;
  private litFocus: number | null = null;
  /** Mark/badge pairs reused across frames; extras are hidden, never destroyed. */
  private markPool: { mark: HTMLElement; badge: HTMLElement; grow?: Animation }[] = [];
  /** samePage() per snip URL, valid while location.href is `pageUrlsFor`. */
  private pageUrls = new Map<string, boolean>();
  private pageUrlsFor = '';
  private raf = 0;
  private toastTimer = 0;
  private resizeObserver = new ResizeObserver(() => this.positionTray());

  // tray parts that are updated in place
  private titleEl = h('span', { class: 'head-title' });
  private liveDot = h('span', { class: 'live' });
  private subEl = h('span');
  /** Two fixed lines under the buttons: the daemon's status when it's down, a hint otherwise. Same height either way, so nothing moves. */
  private daemonNote = h('div', { class: 'daemon-note', ariaLive: 'polite' });
  private daemonMode: 'offline' | 'watching' | 'idle' | undefined;
  private retryTimer = 0;
  private pauseBtn = h('button', { class: 'icon pause' });
  private freezeBtn = h('button', { class: 'icon freeze' }, icon('freeze'));
  private collapseBtn = h('button', { class: 'icon', title: 'Collapse', ariaLabel: 'Collapse' }, icon('collapse'));
  private pauseIcon = icon('pause');
  private playIcon = icon('play');
  private pillPauseIcon = icon('pause');
  private pillPlayIcon = icon('play');
  private messageEl = h('textarea', { class: 'message', rows: 1, placeholder: 'Context for the whole batch', ariaLabel: 'Context for the whole batch' });
  private listEl = h('div', { class: 'list' });
  private newBtn = h('button', { class: 'btn ghost', title: 'Remove every snip and start over' });
  private sendBtn = h('button', { class: 'btn primary' });
  private listKey = '';
  /** The page's top-layer elements we last raised ourselves above. */
  private below = new Set<Element>();
  /** Rendered rows by snip id, with the key they were rendered from, so an update only touches rows that changed. */
  private rows = new Map<string, { key: string; el: HTMLElement }>();
  private labelKey = '';
  /** Snip ids already shown in the list, so only a new one slides in. */
  private seen: Set<string> | null = null;
  /** Our element that took pointer capture during the current press (a drag): it gets the rest of the gesture, its click included, wherever the pointer is. Cleared on the next press, since lostpointercapture only fires lazily. */
  private captured: Element | null = null;

  constructor() {
    const style = h('style', { textContent: CSS });
    this.root.append(style, this.layer);
    this.layer.append(this.hoverBox, this.hoverLabel, this.dragBox, this.marks, this.noteBox, this.peek, this.tray, this.pill, this.toastEl, this.alertEl);
    // The host is the top-layer popover so the page's z-index can never cover it.
    this.host.setAttribute('popover', 'manual');
    this.host.style.cssText =
      'all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; ' +
      'margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; ' +
      'overflow: visible !important; pointer-events: none !important; display: block !important; z-index: 2147483647 !important;';
    this.buildTray();
    this.buildNote();
    this.buildPeek();
    this.resizeObserver.observe(this.tray);
    this.resizeObserver.observe(this.pill);
    // Keep keystrokes typed into our UI away from the page's shortcut handlers.
    for (const t of ['keydown', 'keyup', 'keypress', 'input', 'paste', 'copy', 'cut', 'wheel']) {
      this.root.addEventListener(t, (e) => e.stopPropagation());
    }
    // While frozen, the pointer reaching our UI (or focus moving into it) must not look like leaving to the page's
    // document listeners. Stopped at the host, after our own listeners inside it have run.
    for (const t of OWN_EVENTS) this.host.addEventListener(t, (e) => this.freeze.active && e.stopPropagation());
    this.layer.addEventListener('click', blurAfterMouseClick);
    this.layer.addEventListener('animationend', (e) => {
      if (e.target === e.composedPath()[0]) (e.target as Element).classList.remove('enter', 'new');
    });
    const itemOf = (t: EventTarget | null) => {
      const el = t instanceof Element ? t.closest<HTMLElement>('[data-item]') : null;
      return el ? Number(el.dataset.item) : null;
    };
    this.layer.addEventListener('pointerover', (e) => (this.litHover = itemOf(e.target)));
    this.layer.addEventListener('pointerout', (e) => {
      // Leaving our UI for the page: relatedTarget is outside the shadow root.
      if (!(e.relatedTarget instanceof Node) || !this.root.contains(e.relatedTarget)) this.litHover = null;
    });
    this.root.addEventListener('gotpointercapture', (e) => (this.captured = e.target as Element));
    this.layer.addEventListener('focusin', (e) => (this.litFocus = itemOf(e.target)));
    this.layer.addEventListener('focusout', (e) => (this.litFocus = itemOf(e.relatedTarget)));
  }

  // ---------- lifecycle ----------

  async activate() {
    if (this.active) return;
    this.active = true;
    this.paused = false;
    document.documentElement.append(this.host);
    this.raise();
    this.pos = await toBackground<TrayPos>({ t: 'tray:get' }).catch(() => this.pos);
    this.layoutTray();
    this.setState(await toBackground<UiState>({ t: 'state' }));
    this.layoutTray();
    for (const t of BLOCKED_EVENTS) addEventListener(t, this.onBlocked, true);
    addEventListener('pointermove', this.onMove, true);
    for (const t of HOVER_EVENTS) addEventListener(t, this.onHoverEvent, true);
    addEventListener('keydown', this.onKeyDown, true);
    addEventListener('keyup', this.onKeyUp, true);
    addEventListener('blur', this.onWindowBlur);
    addEventListener('resize', this.onResize);
    this.loop();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    for (const t of BLOCKED_EVENTS) removeEventListener(t, this.onBlocked, true);
    removeEventListener('pointermove', this.onMove, true);
    for (const t of HOVER_EVENTS) removeEventListener(t, this.onHoverEvent, true);
    removeEventListener('keydown', this.onKeyDown, true);
    removeEventListener('keyup', this.onKeyUp, true);
    removeEventListener('blur', this.onWindowBlur);
    removeEventListener('resize', this.onResize);
    cancelAnimationFrame(this.raf);
    this.freeze.stop(this.pointerAt());
    this.syncRetry(false);
    this.closeViewer?.();
    this.hidePeek();
    this.pending = null;
    this.host.hidePopover?.();
    this.host.remove();
  }

  /**
   * Re-show so we sit above popovers/dialogs the page opened after us. Only when there is a new one: hiding the
   * popover display:nones our whole UI for a frame, which replays the tray's entrance and drops its scroll.
   */
  private raise() {
    const above = new Set(document.querySelectorAll(':popover-open, dialog:modal, :fullscreen'));
    above.delete(this.host);
    const fresh = [...above].some((el) => !this.below.has(el));
    this.below = above;
    try {
      if (!this.host.matches(':popover-open')) this.host.showPopover();
      else if (fresh) {
        this.host.hidePopover();
        this.host.showPopover();
      }
    } catch {
      // popover unsupported: the max z-index fallback applies
    }
  }

  setState(state: UiState) {
    this.state = state;
    const ids = new Set(state.batch.snips.map((s) => s.id));
    for (const id of this.markEls.keys()) if (!ids.has(id)) this.markEls.delete(id);
    forgetShots(ids);
    this.renderTray();
  }

  // ---------- picking ----------

  private isOwn(e: Event) {
    return e.composedPath().includes(this.host);
  }

  private get picking() {
    return this.active && !this.paused && !this.passthrough && !this.busy && !this.closeViewer;
  }

  private candidate(): Element | null {
    let el = this.base;
    for (let i = 0; i < this.depth && el?.parentElement && el.parentElement !== document.documentElement; i++) el = el.parentElement;
    return el;
  }

  /**
   * A press on our UI must never reach the page: its outside-click handlers would close the menu or modal the
   * user is in the middle of. Stop the real event before any page listener runs and replay it non-composed, so it
   * stays inside our shadow root. The real event's default actions (focus, text selection) still happen.
   */
  private isolate(e: Event) {
    e.stopImmediatePropagation();
    const target = this.innerTarget(e);
    if (target?.getRootNode() !== this.root) return;
    // Pulling focus off the page's element is also an outside interaction: buttons don't need it.
    if (e.type === 'mousedown' && document.activeElement !== this.host && !isEditable(target)) e.preventDefault();
    const init: Record<string, unknown> = {};
    for (const k in e) init[k] = (e as unknown as Record<string, unknown>)[k];
    init.composed = false;
    target.dispatchEvent(new (e.constructor as typeof Event)(e.type, init));
  }

  /** The element inside our closed shadow root an event is aimed at: the window only sees the host. */
  private innerTarget(e: Event): Element | null {
    if (e.type === 'pointerdown' || e.type === 'touchstart') this.captured = null;
    if (this.captured) return this.captured;
    // A keyboard-activated click has no coordinates; it lands on the focused button.
    if (e.type === 'click' && (e as MouseEvent).detail === 0) return this.root.activeElement;
    const p = e instanceof MouseEvent ? e : (e as TouchEvent).changedTouches?.[0];
    return p ? this.root.elementFromPoint(p.clientX, p.clientY) : null;
  }

  private onBlocked = (e: Event) => {
    if (!this.active) return;
    // A press that started on the page owns the gesture even if it ends over our tray.
    if (this.isOwn(e) && (this.paused || this.passthrough || !(this.down && e.type === 'pointerup'))) return this.isolate(e);
    if (this.paused || this.passthrough) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.busy) {
      this.down = null;
      return;
    }
    const pe = e as PointerEvent;
    if (e.type === 'pointerdown' && pe.button === 0) {
      this.down = { x: pe.clientX, y: pe.clientY };
      this.dragging = false;
    } else if (e.type === 'pointerup' && this.down) {
      const start = this.down;
      this.down = null;
      if (this.dragging) {
        this.dragging = false;
        this.dragBox.style.display = 'none';
        const rect = { x: Math.min(start.x, pe.clientX), y: Math.min(start.y, pe.clientY), width: Math.abs(pe.clientX - start.x), height: Math.abs(pe.clientY - start.y) };
        void this.snip({ kind: 'region', rect: toPage(rect) });
      } else {
        const el = this.candidate();
        if (el) void this.snip({ kind: 'element', el });
      }
    }
  };

  private onMove = (e: PointerEvent) => {
    const own = this.isOwn(e);
    this.pointerOnPage = !own;
    if (!own) {
      const t = e.composedPath()[0];
      if (t instanceof Element) this.lastPageTarget = t;
    }
    this.track(e);
    if (this.freeze.active && !own) e.stopImmediatePropagation();
  };

  private onHoverEvent = (e: Event) => {
    if (this.freeze.active && !this.isOwn(e)) e.stopImmediatePropagation();
  };

  private track(e: PointerEvent) {
    if (!this.picking) return;
    if (this.down && (e.buttons & 1)) {
      const dx = e.clientX - this.down.x;
      const dy = e.clientY - this.down.y;
      if (!this.dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD) this.dragging = true;
      if (this.dragging) {
        this.dragBox.style.display = 'block';
        place(this.dragBox, { x: Math.min(this.down.x, e.clientX), y: Math.min(this.down.y, e.clientY), width: Math.abs(dx), height: Math.abs(dy) });
        return;
      }
    }
    if (this.isOwn(e)) return;
    const target = e.composedPath()[0];
    if (target instanceof Element && target !== this.base) {
      this.base = target;
      this.depth = 0;
    }
  }

  private pointerAt() {
    return this.pointerOnPage ? this.lastPageTarget : null;
  }

  private toggleFreeze() {
    if (this.freeze.active) {
      this.freeze.stop(this.pointerAt());
      this.toast('Page unfrozen');
    } else {
      this.freeze.start(this.lastPageTarget, this.pointerOnPage);
      this.toast('Page frozen: hover and animations held. F to release.');
    }
    this.renderTray();
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active || this.isOwn(e)) return;
    if (e.key === 'Escape') {
      if (this.pending) this.discard();
      else if (this.dragging) {
        this.dragging = false;
        this.down = null;
        this.dragBox.style.display = 'none';
      } else return;
    } else if (this.paused || isEditable(document.activeElement)) {
      return;
    } else if (e.key === ' ') {
      this.passthrough = true;
      this.layer.classList.add('passthrough');
    } else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.toggleFreeze();
    } else if (e.key === '[' || e.key === ']') {
      const before = this.candidate();
      this.depth = Math.max(0, this.depth + (e.key === '[' ? 1 : -1));
      if (this.candidate() === before && e.key === '[') this.depth--;
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key === ' ' && this.passthrough) {
      this.passthrough = false;
      this.layer.classList.remove('passthrough');
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  private onWindowBlur = () => {
    this.passthrough = false;
    this.layer.classList.remove('passthrough');
  };

  private onResize = () => this.positionTray();

  // ---------- snipping ----------

  private async snip(target: Target) {
    if (this.busy) return;
    if (this.pending) await this.commit();
    this.busy = true;
    try {
      const { id, n } = await toBackground<{ id: string; n: number }>({ t: 'reserve' });
      this.raise();

      let rect = target.kind === 'element' ? domRect(target.el) : toViewport(target.rect);
      if (!contains(viewportRect(), rect) && rect.height <= innerHeight && rect.width <= innerWidth) {
        if (target.kind === 'element') target.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        else scrollBy({ left: rect.x < 0 ? rect.x - 8 : Math.max(0, rect.x + rect.width - innerWidth + 8), top: rect.y < 0 ? rect.y - 8 : Math.max(0, rect.y + rect.height - innerHeight + 8), behavior: 'instant' });
        await frame();
        rect = target.kind === 'element' ? domRect(target.el) : toViewport(target.rect);
      }
      const truncated = !contains(viewportRect(), rect);
      const crop = intersect({ x: rect.x - CROP_PADDING, y: rect.y - CROP_PADDING, width: rect.width + CROP_PADDING * 2, height: rect.height + CROP_PADDING * 2 }, viewportRect());

      // Show this snip's mark in the shot, hide the rest of our UI. The tray and pill only hide when they would
      // be in the crop (with room for their shadow), so most snips don't blink them.
      this.shooting = { target, n };
      for (const el of [this.tray, this.pill]) {
        const r = el.getBoundingClientRect();
        const near = intersect({ x: r.x - 32, y: r.y - 32, width: r.width + 64, height: r.height + 64 }, crop);
        el.classList.toggle('in-shot', near.width > 0 && near.height > 0);
      }
      this.layer.classList.add('capturing');
      await frame();
      await frame();
      let shot: CaptureResult;
      try {
        shot = await toBackground<CaptureResult>({ t: 'capture', req: { crop, viewport: { width: innerWidth, height: innerHeight } } satisfies CaptureRequest });
      } finally {
        this.layer.classList.remove('capturing');
        this.shooting = null;
      }

      const draft: SnipDraft = {
        v: SCHEMA_VERSION,
        id,
        n,
        kind: target.kind,
        createdAt: new Date().toISOString(),
        note: '',
        page: pageInfo(),
        screenshot: { crop: toPage(crop), truncated },
        frozen: this.freeze.active || undefined,
      };
      let fibers: (FiberInfo | undefined)[];
      if (target.kind === 'element') {
        draft.element = captureElement(target.el);
        fibers = probeFibers([target.el]);
      } else {
        const { els, truncated: more } = regionMembers(target.rect, (el) => el === this.host);
        draft.region = { rect: target.rect, elements: els.map(captureMember), elementsTruncated: more };
        fibers = probeFibers(els);
      }
      this.pending = { draft, png: shot.png, thumb: shot.thumb, fibers, target };
      const comp = target.kind === 'element' ? fibers[0]?.components[0] : undefined;
      const desc = draft.element?.descriptor ?? `region ${Math.round(rect.width)} × ${Math.round(rect.height)}`;
      this.openNote(rect, n, comp ? `${comp} · ${desc}` : desc);
    } catch (err) {
      this.toast(`Snip failed: ${(err as Error).message}`, true);
    } finally {
      this.busy = false;
    }
  }

  private async commit() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.noteBox.style.display = 'none';
    p.draft.note = this.noteText.value.trim();
    try {
      await toBackground({ t: 'snip:add', snip: p.draft, png: p.png, thumb: p.thumb, fibers: p.fibers });
    } catch (err) {
      this.toast(`Could not save snip: ${(err as Error).message}`, true);
    }
  }

  private discard() {
    this.pending = null;
    this.noteBox.style.display = 'none';
  }

  // ---------- note box ----------

  private buildNote() {
    this.noteBox.style.display = 'none';
    this.noteText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.discard();
      }
    });
  }

  private openNote(rect: Rect, n: number, label: string) {
    const head = h('div', { class: 'note-head' }, h('span', { class: 'tn', textContent: String(n) }), h('span', { textContent: label, title: label }));
    const foot = h('div', { class: 'note-foot' }, h('span', {}, kbd('⏎'), ' Save'), h('span', {}, kbd('⇧⏎'), ' New line'), h('span', {}, kbd('esc'), ' Discard'));
    this.noteBox.replaceChildren(head, this.noteText, foot);
    this.noteText.ariaLabel = `Note for #${n}`;
    this.noteText.value = '';
    const w = 288;
    const estH = 150;
    const below = rect.y + rect.height + 10;
    const y = below + estH < innerHeight ? below : Math.max(8, rect.y - estH - 10);
    const x = Math.min(Math.max(8, rect.x), innerWidth - w - 8);
    place(this.noteBox, { x, y });
    // Grow out of the snipped element's corner; re-showing restarts the animation.
    this.noteBox.style.transformOrigin = `${Math.min(Math.max(0, rect.x - x + 12), w)}px ${y > rect.y ? 0 : estH}px`;
    this.noteBox.style.display = 'block';
    enter(this.noteBox);
    this.noteText.focus({ preventScroll: true });
  }

  // ---------- marks ----------

  private isSamePage(url: string) {
    // SPA navigation changes the page without a state push.
    if (this.pageUrlsFor !== location.href) {
      this.pageUrls.clear();
      this.pageUrlsFor = location.href;
    }
    let same = this.pageUrls.get(url);
    if (same === undefined) this.pageUrls.set(url, (same = samePage(url)));
    return same;
  }

  private snipRect(s: Snip): Rect | null {
    if (s.region) return toViewport(s.region.rect);
    if (!s.element) return null;
    let el = this.markEls.get(s.id);
    // Re-resolve when the page re-rendered the node (or hadn't mounted it yet).
    if (!el?.isConnected) this.markEls.set(s.id, (el = resolveSelector(s.element.selector)));
    return el ? domRect(el) : null;
  }

  private drawMarks(marks: Mark[], lit: number | null) {
    while (this.markPool.length < marks.length) {
      const pair = { mark: h('div', { class: 'mark' }), badge: h('div', { class: 'badge' }) };
      this.markPool.push(pair);
      this.marks.append(pair.mark, pair.badge);
    }
    this.markPool.forEach((pair, i) => {
      const { mark, badge } = pair;
      const m = marks[i];
      setHidden(mark, !m);
      setHidden(badge, !m);
      if (!m) return;
      placeBox(mark, m.r);
      setStyle(badge, 'translate', `${Math.max(2, m.r.x - 10)}px ${Math.max(2, m.r.y - 10)}px`);
      const n = String(m.n);
      if (badge.textContent !== n) badge.textContent = n;
      const on = m.n === lit;
      if (mark.hasAttribute('data-lit') !== on) {
        mark.toggleAttribute('data-lit', on);
        badge.toggleAttribute('data-lit', on);
        // Reversing a running grow keeps an interrupted hover smooth instead of snapping back to the start.
        if (pair.grow?.playState === 'running') pair.grow.reverse();
        else if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          pair.grow = badge.animate({ scale: on ? [1, 1.35] : [1.35, 1] }, { duration: 200, easing: EASE });
      }
    });
  }

  /** Each frame reads every rect first, then writes, so the page is laid out once per frame, not once per snip. */
  private loop = () => {
    if (!this.active) return;
    this.freeze.sweep();
    // Reads.
    const marks: Mark[] = [];
    for (const s of this.state?.batch.snips ?? []) {
      if (!this.isSamePage(s.page.url)) continue;
      const r = this.snipRect(s);
      if (r) marks.push({ r, n: s.n });
    }
    const current = this.pending ? { target: this.pending.target, n: this.pending.draft.n } : this.shooting;
    if (current) {
      const t = current.target;
      marks.push({ r: t.kind === 'element' ? domRect(t.el) : toViewport(t.rect), n: current.n });
    }
    const el = this.picking && !this.dragging ? this.candidate() : null;
    const hover = el?.isConnected ? domRect(el) : null;
    // Last frame's label size: measuring after this frame's text write would force a layout.
    const labelSize = { width: this.hoverLabel.offsetWidth, height: this.hoverLabel.offsetHeight };

    // Writes.
    this.drawMarks(marks, this.litHover ?? this.litFocus);
    setHidden(this.hoverBox, !hover);
    setHidden(this.hoverLabel, !hover);
    if (el && hover) {
      placeBox(this.hoverBox, hover);
      const desc = descriptor(el);
      const dims = `${Math.round(hover.width)} × ${Math.round(hover.height)}`;
      const key = `${desc}\n${dims}`;
      if (this.labelKey !== key) {
        this.labelKey = key;
        this.hoverLabel.replaceChildren(h('span', { textContent: desc }), h('small', { textContent: dims }));
      }
      // Just unhidden, it measured 0×0: estimate from the monospace text so the first frame stays on-screen too.
      const size = labelSize.width ? labelSize : { width: (desc.length + dims.length) * 7 + 22, height: 22 };
      const at = placeLabel(hover, size, viewportRect());
      setStyle(this.hoverLabel, 'transform', `translate(${at.x}px, ${at.y}px)`);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  // ---------- tray ----------

  private buildTray() {
    const closeBtn = h('button', { class: 'icon', title: 'Close pinpoint on this tab', ariaLabel: 'Close pinpoint on this tab' }, icon('close'));
    const headText = h('div', { class: 'head-text' }, this.titleEl, h('span', { class: 'head-sub' }, this.liveDot, this.subEl));
    const head = h('div', { class: 'tray-head' }, headText, this.freezeBtn, this.pauseBtn, this.collapseBtn, closeBtn);
    const setNewLabel = stackedLabels(this.newBtn, ['Clear', 'Clear all?']);
    const foot = h('div', { class: 'foot' }, this.messageEl, h('div', { class: 'row' }, this.newBtn, this.sendBtn), this.daemonNote);
    this.tray.append(head, this.listEl, foot);

    this.pill.append(this.pillN, h('span', { class: 'rule' }), this.pillFreeze, this.pillPause, this.pillCopy, h('span', { class: 'rule' }), this.expandBtn);

    for (const b of [this.pauseBtn, this.pillPause]) {
      b.addEventListener('click', () => {
        this.paused = !this.paused;
        this.renderTray();
      });
    }
    for (const b of [this.freezeBtn, this.pillFreeze]) b.addEventListener('click', () => this.toggleFreeze());
    this.pillCopy.addEventListener('click', () => void this.send());
    this.collapseBtn.addEventListener('click', (e) => {
      this.setCollapsed(true);
      if (e.detail === 0) this.expandBtn.focus();
    });
    this.expandBtn.addEventListener('click', (e) => {
      this.setCollapsed(false);
      if (e.detail === 0) this.collapseBtn.focus();
    });
    closeBtn.addEventListener('click', () => {
      void toBackground({ t: 'close' });
      this.deactivate();
    });
    this.messageEl.addEventListener('change', () => void toBackground({ t: 'batch:message', message: this.messageEl.value }));
    this.messageEl.addEventListener('keydown', blurOnEscape);
    let confirmTimer = 0;
    const newBtn = this.newBtn;
    newBtn.addEventListener('click', () => {
      // Two-step instead of confirm(), which would freeze the page.
      if (this.state?.batch.snips.length && newBtn.dataset.armed !== '1') {
        newBtn.dataset.armed = '1';
        setNewLabel('Clear all?');
        confirmTimer = window.setTimeout(() => {
          delete newBtn.dataset.armed;
          setNewLabel('Clear');
        }, 3000);
        return;
      }
      clearTimeout(confirmTimer);
      delete newBtn.dataset.armed;
      setNewLabel('Clear');
      this.messageEl.value = '';
      void toBackground({ t: 'batch:new' });
    });
    this.sendBtn.addEventListener('click', () => void this.send());

    this.draggable(head);
    this.draggable(this.pill);
  }

  /** Drag `handle` to move the tray or pill. A drag swallows the click it ends with; a plain click goes through. */
  private draggable(handle: HTMLElement) {
    handle.addEventListener('pointerdown', (e) => {
      const btn = (e.target as Element).closest('button');
      if ((btn && btn !== handle) || e.button !== 0) return;
      const box = this.pos.collapsed ? this.pill : this.tray;
      const start = { x: e.clientX, y: e.clientY };
      const r = box.getBoundingClientRect();
      let moved = false;
      handle.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - start.x;
        const dy = ev.clientY - start.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        if (!moved) this.hidePeek();
        moved = true;
        this.pos.x = (r.left + dx + r.width / 2) / innerWidth;
        this.pos.y = (r.top + dy + r.height / 2) / innerHeight;
        this.positionTray();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        if (!moved) return;
        void toBackground({ t: 'tray:set', pos: this.pos });
        // The swallowed click skips blurAfterMouseClick, so drop the focus the press gave the pill here.
        if (this.root.activeElement === handle) handle.blur();
        const swallow = (ev: Event) => ev.stopImmediatePropagation();
        handle.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => handle.removeEventListener('click', swallow, { capture: true }));
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  private setCollapsed(collapsed: boolean) {
    this.pos.collapsed = collapsed;
    void toBackground({ t: 'tray:set', pos: this.pos });
    if (collapsed) this.hidePeek();
    this.layoutTray();
  }

  private layoutTray() {
    const [shown, hidden] = this.pos.collapsed ? [this.pill, this.tray] : [this.tray, this.pill];
    if (shown.style.display !== 'flex') {
      shown.style.display = 'flex';
      enter(shown);
    }
    hidden.style.display = 'none';
    this.positionTray();
  }

  private renderDaemon(offline: boolean, watching: boolean) {
    this.syncRetry(offline);
    const mode = offline ? 'offline' : watching ? 'watching' : 'idle';
    if (this.daemonMode === mode) return;
    this.daemonMode = mode;
    this.daemonNote.classList.toggle('offline', offline);
    if (mode === 'watching') {
      this.daemonNote.replaceChildren(h('b', { textContent: 'Your agent is watching.' }), ' Send hands it the batch, and copies it too.');
      return;
    }
    if (mode === 'idle') {
      this.daemonNote.replaceChildren('Paste into your agent, or ask it to ', h('code', { textContent: 'watch pinpoint' }), ' so Send goes straight to it.');
      return;
    }
    const help = h('button', { class: 'link', textContent: 'see setup', title: 'Open the install instructions in a new tab' });
    help.addEventListener('click', () => void toBackground({ t: 'help' }));
    this.daemonNote.replaceChildren(
      h('b', { textContent: 'The pinpoint daemon isn’t running.' }),
      ' Copy still works. Run ',
      h('code', { textContent: START_DAEMON }),
      ', or ',
      help,
      '.',
    );
  }

  /** While the note says the daemon is down, nudge the background to retry, so the note goes as soon as it's up. */
  private syncRetry(offline: boolean) {
    const want = offline && this.active;
    if (want && !this.retryTimer) this.retryTimer = window.setInterval(() => void toBackground({ t: 'state' }).catch(() => {}), RETRY_MS);
    else if (!want && this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = 0;
    }
  }

  /** Runs whenever the tray or pill changes size too, so a growing tray never slides off-screen. */
  private positionTray() {
    const box = this.pos.collapsed ? this.pill : this.tray;
    // Layout size, not the bounding rect: the entrance animation scales the box down while it plays.
    place(box, clampToViewport(this.pos, { width: box.offsetWidth, height: box.offsetHeight }, viewportRect()));
  }

  private renderTray() {
    const s = this.state;
    const snips = s ? [...s.batch.snips].sort((a, b) => a.n - b.n) : [];
    const count = plural(snips.length, 'snip');
    update(this.titleEl, 'textContent', snips.length ? count : 'pinpoint');
    // Until the first state arrives, assume connected rather than flash the offline note.
    const offline = s ? !s.daemon : false;
    const frozen = this.freeze.active;
    update(this.subEl, 'textContent', frozen ? `${this.paused ? 'Paused' : 'Picking'} · page frozen` : this.paused ? 'Paused. The page works normally.' : 'Picking');
    for (const b of [this.freezeBtn, this.pillFreeze]) {
      update(b, 'ariaPressed', String(frozen));
      update(b, 'ariaLabel', frozen ? 'Unfreeze the page' : 'Freeze the page');
      update(b, 'title', frozen ? 'Unfreeze the page (F)' : 'Freeze the page: hold hover states and pause animations (F)');
    }
    this.liveDot.classList.toggle('off', this.paused);
    const watching = Boolean(s?.watching);
    this.renderDaemon(offline, watching);
    update(this.pauseBtn, 'ariaPressed', String(this.paused));
    update(this.pauseBtn, 'ariaLabel', this.paused ? 'Resume picking' : 'Pause picking');
    update(this.pauseBtn, 'title', this.paused ? 'Resume picking' : 'Pause picking (or hold Space)');
    const pauseIcon = this.paused ? this.playIcon : this.pauseIcon;
    if (this.pauseBtn.firstChild !== pauseIcon) this.pauseBtn.replaceChildren(pauseIcon);
    update(this.pillPause, 'ariaPressed', String(this.paused));
    update(this.pillPause, 'ariaLabel', this.pauseBtn.ariaLabel);
    update(this.pillPause, 'title', this.pauseBtn.title);
    const pillPauseIcon = this.paused ? this.pillPlayIcon : this.pillPauseIcon;
    if (this.pillPause.firstChild !== pillPauseIcon) this.pillPause.replaceChildren(pillPauseIcon);
    update(this.pillCopy, 'disabled', !snips.length);
    update(this.pillCopy, 'title', watching ? 'Send the batch to your agent (also copies it)' : 'Copy the batch as markdown');
    update(this.pillCopy, 'ariaLabel', watching ? 'Send the batch to your agent' : 'Copy the batch');
    const pillCopyIcon = watching ? this.sendIcon : this.copyIcon;
    if (this.pillCopy.firstChild !== pillCopyIcon) this.pillCopy.replaceChildren(pillCopyIcon);
    this.pill.classList.toggle('paused', this.paused);
    this.pill.classList.toggle('empty', !snips.length);
    update(this.pillN, 'textContent', String(snips.length));
    update(this.pillN, 'title', count);
    update(this.expandBtn, 'ariaLabel', `Expand pinpoint, ${count}${this.paused ? ', paused' : ''}${frozen ? ', page frozen' : ''}${offline ? ', daemon not running' : ''}`);
    update(this.expandBtn, 'title', offline ? 'Expand. The pinpoint daemon is not running; the tray says how to start it.' : 'Expand');
    this.expandBtn.classList.toggle('offline', offline);
    const verb = watching ? 'Send' : 'Copy';
    update(this.sendBtn, 'textContent', s?.batch.sentAt ? `${verb} again` : snips.length ? `${verb} ${count}` : verb);
    update(this.sendBtn, 'title', watching ? 'Hand the batch to your watching agent; it is copied as markdown too' : 'Copy the batch as markdown to paste into your agent');
    update(this.sendBtn, 'disabled', !snips.length);
    update(this.newBtn, 'hidden', !snips.length);
    if (s && this.root.activeElement !== this.messageEl) update(this.messageEl, 'value', s.batch.message);

    // Don't rebuild the list under the user's cursor while they edit a note.
    const rowKey = (x: Snip) => JSON.stringify([x.n, x.page.url, x.element?.selector, ident(x), x.note, x.ink?.length ?? 0]);
    const key = JSON.stringify(snips.map((x) => [x.id, rowKey(x)]));
    if (key === this.listKey || this.listEl.contains(this.root.activeElement)) return;
    this.listKey = key;
    if (!snips.length) {
      this.seen = new Set();
      this.rows.clear();
      const keys = h('div', { class: 'keys' }, kbd('Drag'), h('span', { textContent: 'Snip a region' }), kbd('[ ]'), h('span', { textContent: 'Parent / child' }), kbd('Space'), h('span', { textContent: 'Hold to use the page' }), kbd('Esc'), h('span', { textContent: 'Cancel' }));
      this.listEl.replaceChildren(h('div', { class: 'empty' }, h('b', { textContent: 'Click anything that feels off' }), h('p', { textContent: 'Each snip carries a screenshot, styles and its source line.' }), keys));
      return;
    }
    // Reuse unchanged rows and leave rows already in place untouched: re-inserting a node restarts its animations.
    const seen = this.seen;
    const rows = new Map<string, { key: string; el: HTMLElement }>();
    for (const x of snips) {
      const k = rowKey(x);
      const old = this.rows.get(x.id);
      if (old?.key === k) rows.set(x.id, old);
      else {
        const el = this.renderItem(x);
        if (seen && !seen.has(x.id)) el.classList.add('new');
        rows.set(x.id, { key: k, el });
      }
    }
    // Sizes the number column for the widest number, so every row's text starts at the same x.
    this.listEl.style.setProperty('--digits', String(Math.max(...snips.map((x) => String(x.n).length))));
    const want = [...rows.values()].map((r) => r.el);
    for (const el of [...this.listEl.children]) if (!want.includes(el as HTMLElement)) el.remove();
    want.forEach((el, i) => {
      if (this.listEl.children[i] !== el) this.listEl.insertBefore(el, this.listEl.children[i] ?? null);
    });
    this.rows = rows;
    this.seen = new Set(snips.map((x) => x.id));
  }

  private renderItem(s: Snip): HTMLElement {
    const id = ident(s);
    const same = samePage(s.page.url);
    const line = h('div', { class: 'line' }, h('span', { class: `name${id.mono ? ' mono' : ''}`, textContent: id.name, title: id.mono ? id.name : `${id.name} · ${id.descriptor}` }));
    if (s.ink?.length) line.append(h('span', { class: 'marked', role: 'img', ariaLabel: 'Screenshot marked up', title: 'Screenshot marked up' }, icon('pen')));
    if (!same) {
      const path = new URL(s.page.url).pathname;
      line.append(h('span', { class: 'where', textContent: `on ${path}`, title: `Snipped on ${path}, not on this page` }));
    }
    if (same && s.element && !resolveSelector(s.element.selector)) line.append(h('span', { class: 'tag', textContent: 'Detached', title: 'The element is not on the page any more' }));

    const sub = h('div', { class: 'sub' });
    if (id.source) sub.append(this.locButton(id.source), h('span', { class: 'sep', textContent: '·' }));
    else if (id.unresolved) sub.append(h('span', { textContent: 'No source line', title: 'React reported the component but not where it was written' }), h('span', { class: 'sep', textContent: '·' }));
    sub.append(h('span', { class: 'dims', textContent: id.dims }));

    const note = h('textarea', { value: s.note, rows: 1, placeholder: 'Add a note', ariaLabel: `Note for #${s.n}` });
    note.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        note.blur();
      }
    });
    note.addEventListener('keydown', blurOnEscape);
    note.addEventListener('change', () => void toBackground({ t: 'snip:note', id: s.id, note: note.value.trim() }));

    const zoom = h('button', { class: 'icon', title: 'Zoom & mark up', ariaLabel: `Zoom and mark up #${s.n}` }, icon('zoom'));
    zoom.dataset.view = String(s.n);
    zoom.addEventListener('click', () => this.openViewer(s.id));
    const del = h('button', { class: 'icon', title: 'Remove', ariaLabel: `Remove #${s.n}` }, icon('close'));
    del.addEventListener('click', () => void toBackground({ t: 'snip:delete', id: s.id }));

    const row = h('div', { class: 'item' }, h('span', { class: 'tn', textContent: String(s.n) }), h('div', { class: 'who' }, line, sub), note, h('div', { class: 'acts' }, zoom, del));
    row.dataset.item = String(s.n);
    row.dataset.id = s.id;
    return row;
  }

  /** `File.tsx:LINE`, a button that copies the full path. Only the file name truncates. */
  private locButton(src: { file: string; line: number; full: string }): HTMLButtonElement {
    const file = h('span', { class: 'file', textContent: src.file.replace(/:\d+$/, '') });
    const ln = h('span', { class: 'ln', textContent: `:${src.line}` });
    const b = h('button', { class: 'loc', title: `Copy ${src.full}`, ariaLabel: `Copy source path ${src.full}` }, file, ln);
    b.addEventListener('click', async () => {
      if (b.dataset.done) return;
      try {
        await navigator.clipboard.writeText(src.full);
      } catch (err) {
        return this.toast(`Could not copy: ${(err as Error).message}`, true);
      }
      // Keep the width so "Copied" doesn't shift the size after it.
      b.style.width = `${b.offsetWidth}px`;
      b.dataset.done = '1';
      b.replaceChildren(icon('check'), h('span', { textContent: 'Copied' }));
      setTimeout(() => {
        b.replaceChildren(file, ln);
        b.style.width = '';
        delete b.dataset.done;
      }, 1500);
    });
    return b;
  }

  // ---------- screenshot preview and viewer ----------

  private snipById(id: string) {
    return this.state?.batch.snips.find((s) => s.id === id);
  }

  /** A `w`×`h` picture of the snip's screenshot with its marks on top, drawn once the image has loaded. Its parts are absolutely positioned against the nearest positioned ancestor. */
  private shotPicture(s: Snip, w: number, h: number): HTMLElement {
    const box = fitBox(s.screenshot.crop, w, h);
    const wrap = document.createElement('div');
    const svg = inkSvg(s.screenshot.crop.width, s.screenshot.crop.height);
    Object.assign(svg.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    drawInk(svg, s.ink ?? []);
    wrap.append(svg);
    void loadShot(s.id, this.state?.thumbs[s.id]).then((bmp) => {
      if (!bmp) return;
      const c = document.createElement('canvas');
      c.width = Math.round(box.width * devicePixelRatio);
      c.height = Math.round(box.height * devicePixelRatio);
      Object.assign(c.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      wrap.prepend(c);
    });
    return wrap;
  }

  private buildPeek() {
    const peek = this.peek;
    let shown: string | null = null;
    let showT = 0;
    let hideT = 0;
    let over: HTMLElement | null = null;
    const hide = () => {
      clearTimeout(showT);
      showT = 0;
      peek.classList.remove('show');
      shown = null;
    };
    this.hidePeek = hide;

    const placeFor = (row: HTMLElement) => {
      const s = this.snipById(row.dataset.id ?? '');
      if (!s || this.pos.collapsed || !row.isConnected || this.closeViewer) return hide();
      if (shown !== s.id) {
        shown = s.id;
        peek.dataset.item = String(s.n);
        const id = ident(s);
        const shot = h('button', { class: 'shot', tabIndex: -1 }, this.shotPicture(s, SHOT.width, SHOT.height), h('span', { class: 'chip' }, icon('zoom'), 'Zoom & mark up'));
        shot.addEventListener('click', () => this.openViewer(s.id));
        peek.replaceChildren(shot, h('div', { class: 'peek-cap' }, h('span', { textContent: id.descriptor }), h('span', { textContent: id.dims })));
      }
      // Beside the tray and centred on the row, on whichever side with room keeps the snip's own mark
      // (and then the others) uncovered.
      const t = this.tray.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const w = PEEK_WIDTH;
      const ph = peek.offsetHeight;
      const mid = r.top + r.height / 2;
      const gap = 10;
      const y = Math.min(Math.max(8, mid - ph / 2), innerHeight - ph - 8);
      const xs = [t.left - w - gap, t.right + gap].filter((x) => x >= 8 && x + w <= innerWidth - 8);
      if (t.left - w - gap < 8) xs.reverse();
      const rects = new Map(this.state!.batch.snips.filter((x) => this.isSamePage(x.page.url)).map((x) => [x.id, this.snipRect(x)]));
      const own = rects.get(s.id) ?? null;
      const others = [...rects].filter(([k, v]) => k !== s.id && v).map(([, v]) => v!);
      const hits = (m: Rect, x: number) => x < m.x + m.width + 14 && x + w > m.x - 14 && y < m.y + m.height + 14 && y + ph > m.y - 14;
      const cost = (x: number, side: number) => (own && hits(own, x) ? 1000 : 0) + others.filter((m) => hits(m, x)).length * 100 + side * 40;
      const [a, b] = xs;
      const x = a === undefined ? t.left - w - gap : b !== undefined && cost(b, 1) < cost(a, 0) ? b : a;
      const pos = { x, y };
      // left/top, not transform: the entrance animates `scale`, which would also scale a translate.
      place(peek, pos);
      // Commit a hidden preview's position before .show turns on the top transition, so it appears in place.
      if (!peek.classList.contains('show')) void getComputedStyle(peek).top;
      peek.style.transformOrigin = `${pos.x < t.left ? w : 0}px ${Math.min(Math.max(0, mid - pos.y), ph)}px`;
      peek.classList.add('show');
    };
    // Intent delay so skimming the list doesn't flash screenshots over the page; once open it follows instantly.
    const want = (row: HTMLElement, now = false) => {
      clearTimeout(hideT);
      clearTimeout(showT);
      if (now || peek.classList.contains('show')) placeFor(row);
      else
        showT = window.setTimeout(() => {
          showT = 0;
          placeFor(row);
        }, PEEK_DELAY);
    };
    const leave = () => {
      clearTimeout(showT);
      showT = 0;
      over = null;
      clearTimeout(hideT);
      hideT = window.setTimeout(hide, PEEK_DELAY);
    };
    // pointermove, not pointerover: after a scroll hides the preview, the next move brings it back.
    this.listEl.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const row = (e.target as Element).closest<HTMLElement>('[data-item]');
      if (row && (row !== over || (shown === null && !showT))) want(row);
      else if (!row && over) leave();
      over = row;
    });
    this.listEl.addEventListener('pointerleave', leave);
    peek.addEventListener('pointerenter', () => clearTimeout(hideT));
    peek.addEventListener('pointerleave', leave);
    this.listEl.addEventListener('scroll', hide, { passive: true });
  }

  private openViewer(snipId: string) {
    const s = this.snipById(snipId);
    if (!s || this.closeViewer) return;
    this.hidePeek();
    if (this.pending) void this.commit();
    const n = s.n;
    const close = openViewer({
      root: this.root,
      layer: this.layer,
      snip: s,
      id: ident(s),
      shot: loadShot(s.id, this.state?.thumbs[s.id]),
      onInk: (ink: InkMark[]) => {
        s.ink = ink;
        void toBackground({ t: 'snip:ink', id: s.id, ink }).catch((err: Error) => this.toast(`Could not save the marks: ${err.message}`, true));
      },
      onClose: () => {
        this.closeViewer = null;
        this.listKey = '';
        this.renderTray();
        this.listEl.querySelector<HTMLElement>(`[data-view="${n}"]`)?.focus({ preventScroll: true });
      },
    });
    this.closeViewer = close;
  }

  private async send() {
    if (this.pending) await this.commit();
    if (this.root.activeElement === this.messageEl) await toBackground({ t: 'batch:message', message: this.messageEl.value });
    try {
      const res = await toBackground<SendResult>({ t: 'batch:send' });
      if (res.error) return this.toast(res.error, true);
      if (res.warning) {
        await navigator.clipboard.writeText(res.markdown);
        return this.toast(res.warning, true);
      }
      if (res.png) {
        const bytes = Uint8Array.from(atob(res.png), (c) => c.charCodeAt(0));
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/plain': new Blob([res.markdown], { type: 'text/plain' }), 'image/png': new Blob([bytes], { type: 'image/png' }) }),
        ]);
        this.toast('Copied the snip and its screenshot (daemon offline).');
      } else {
        // The agent already has it, so a clipboard refusal (page not focused) is no reason to report a failure.
        const copying = navigator.clipboard.writeText(res.markdown);
        if (res.toAgent) await copying.catch(() => {});
        else await copying;
        const n = plural(this.state?.batch.snips.length ?? 0, 'snip');
        this.toast(res.toAgent ? `Sent ${n} to your agent.` : `Copied ${n}. Paste into your agent.`);
      }
    } catch (err) {
      this.toast(`Send failed: ${(err as Error).message}`, true);
    }
  }

  private toast(text: string, error = false) {
    const [show, other] = error ? [this.alertEl, this.toastEl] : [this.toastEl, this.alertEl];
    other.classList.remove('show');
    other.textContent = '';
    show.textContent = text;
    show.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => show.classList.remove('show'), error ? 6000 : 3000);
  }

  // ---------- live tools ----------

  inspect(selector: string) {
    const el = resolveSelector(selector);
    if (!el) throw new Error(`No element matches ${selector} on ${location.href}`);
    return captureElement(el);
  }

  async prepareLive(selector?: string, region?: Rect): Promise<LivePrepared> {
    let rect: Rect;
    let el: Element | null = null;
    if (selector) {
      el = resolveSelector(selector);
      if (!el) throw new Error(`No element matches ${selector} on ${location.href}`);
      rect = domRect(el);
    } else if (region) {
      rect = toViewport(region);
    } else {
      throw new Error('Nothing to capture: no selector or region');
    }
    if (!contains(viewportRect(), rect) && rect.height <= innerHeight && rect.width <= innerWidth) {
      if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      else scrollTo({ left: region!.x - 8, top: region!.y - 8, behavior: 'instant' });
      await frame();
      rect = el ? domRect(el) : toViewport(region!);
    }
    const truncated = !contains(viewportRect(), rect);
    const crop = intersect({ x: rect.x - CROP_PADDING, y: rect.y - CROP_PADDING, width: rect.width + CROP_PADDING * 2, height: rect.height + CROP_PADDING * 2 }, viewportRect());
    if (this.host.isConnected) {
      this.layer.classList.add('clean');
      await frame();
      await frame();
    }
    return { req: { crop, viewport: { width: innerWidth, height: innerHeight } }, truncated };
  }

  liveDone() {
    this.layer.classList.remove('clean');
  }
}
