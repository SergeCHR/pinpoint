import { SCHEMA_VERSION, type Rect, type Snip } from '@pinpoint/shared';
import { captureElement, captureMember, pageInfo, regionMembers } from './collect';
import type { CaptureRequest, CaptureResult, FiberInfo, LivePrepared, SendResult, SnipDraft, TrayPos, UiState } from './messages';
import { toBackground } from './messages';
import { clampToViewport, placeLabel } from './geometry';
import { icon } from './icons';
import { descriptor, resolveSelector } from './selector';
import { CSS } from './styles';

const DRAG_THRESHOLD = 4;
const CROP_PADDING = 24;
const BLOCKED_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'touchstart', 'touchend', 'dragstart'];

type El<K extends keyof HTMLElementTagNameMap> = HTMLElementTagNameMap[K];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<El<K>> & { class?: string } = {}, ...children: (Node | string)[]): El<K> {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  el.append(...children);
  return el;
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const samePage = (url: string) => {
  const a = new URL(url);
  return a.origin === location.origin && a.pathname === location.pathname && a.search === location.search;
};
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

/** Skip no-op writes so an idle frame doesn't invalidate style. */
function setStyle(el: HTMLElement, prop: 'transform' | 'width' | 'height', value: string) {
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
  private tray = h('div', { class: 'tray' });
  private pill = h('button', { class: 'pill' });
  private noteBox = h('div', { class: 'note' });
  private noteText = h('textarea', { placeholder: 'What feels off?  Shift+Enter for a new line' });

  private active = false;
  private paused = false;
  private passthrough = false;
  private state: UiState | undefined;
  private pos: TrayPos = { x: 1, y: 0.5, collapsed: false };

  private base: Element | null = null;
  private depth = 0;
  private down: { x: number; y: number } | null = null;
  private dragging = false;
  private pending: Pending | null = null;
  /** The snip being photographed: its mark must be in the shot before it becomes pending. */
  private shooting: { target: Target; n: number } | null = null;
  private busy = false;
  private markEls = new Map<string, Element | null>();
  /** The hover target changed: re-render the breadcrumbs in the next frame's write phase. */
  private crumbsStale = false;
  /** Mark/badge pairs reused across frames; extras are hidden, never destroyed. */
  private markPool: { mark: HTMLElement; badge: HTMLElement }[] = [];
  /** samePage() per snip URL, valid while location.href is `pageUrlsFor`. */
  private pageUrls = new Map<string, boolean>();
  private pageUrlsFor = '';
  private raf = 0;
  private toastTimer = 0;
  private resizeObserver = new ResizeObserver(() => this.positionTray());

  // tray parts that are updated in place
  private countEl = h('span', { class: 'count' });
  private pauseBtn = h('button', { class: 'icon' });
  private collapseBtn = h('button', { class: 'icon', title: 'Collapse', ariaLabel: 'Collapse' }, icon('collapse'));
  private pauseIcon = icon('pause');
  private playIcon = icon('play');
  private crumbsEl = h('div', { class: 'crumbs' });
  private messageEl = h('textarea', { class: 'message', placeholder: 'Message for the whole batch (optional)', ariaLabel: 'Message for the whole batch' });
  private listEl = h('div', { class: 'list' });
  private statusEl = h('span', { class: 'status' });
  private sendBtn = h('button', { class: 'primary' });
  private setSendLabel = stackedLabels(this.sendBtn, ['Send', 'Send again']);
  private listKey = '';

  constructor() {
    const style = h('style', { textContent: CSS });
    this.root.append(style, this.layer);
    this.layer.append(this.hoverBox, this.hoverLabel, this.dragBox, this.marks, this.noteBox, this.tray, this.pill, this.toastEl, this.alertEl);
    // The host is the top-layer popover so the page's z-index can never cover it.
    this.host.setAttribute('popover', 'manual');
    this.host.style.cssText =
      'all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; ' +
      'margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; ' +
      'overflow: visible !important; pointer-events: none !important; display: block !important; z-index: 2147483647 !important;';
    this.buildTray();
    this.buildNote();
    this.resizeObserver.observe(this.tray);
    this.resizeObserver.observe(this.pill);
    // Keep keystrokes typed into our UI away from the page's shortcut handlers.
    for (const t of ['keydown', 'keyup', 'keypress', 'input', 'paste', 'copy', 'cut', 'wheel']) {
      this.root.addEventListener(t, (e) => e.stopPropagation());
    }
    this.layer.addEventListener('click', blurAfterMouseClick);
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
    removeEventListener('keydown', this.onKeyDown, true);
    removeEventListener('keyup', this.onKeyUp, true);
    removeEventListener('blur', this.onWindowBlur);
    removeEventListener('resize', this.onResize);
    cancelAnimationFrame(this.raf);
    this.pending = null;
    this.host.hidePopover?.();
    this.host.remove();
  }

  /** Re-show so we sit above popovers/dialogs the page opened after us. */
  private raise() {
    try {
      if (this.host.matches(':popover-open')) this.host.hidePopover();
      this.host.showPopover();
    } catch {
      // popover unsupported: the max z-index fallback applies
    }
  }

  setState(state: UiState) {
    this.state = state;
    this.markEls.clear();
    this.renderTray();
  }

  // ---------- picking ----------

  private isOwn(e: Event) {
    return e.composedPath().includes(this.host);
  }

  private get picking() {
    return this.active && !this.paused && !this.passthrough && !this.busy;
  }

  private candidate(): Element | null {
    let el = this.base;
    for (let i = 0; i < this.depth && el?.parentElement && el.parentElement !== document.documentElement; i++) el = el.parentElement;
    return el;
  }

  private onBlocked = (e: Event) => {
    if (!this.active || this.paused || this.passthrough) return;
    // A press that started on the page owns the gesture even if it ends over our tray.
    if (this.isOwn(e) && !(this.down && e.type === 'pointerup')) return;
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
      this.crumbsStale = true;
    }
  };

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
    } else if (e.key === '[' || e.key === ']') {
      const before = this.candidate();
      this.depth = Math.max(0, this.depth + (e.key === '[' ? 1 : -1));
      if (this.candidate() === before && e.key === '[') this.depth--;
      this.crumbsStale = true;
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

      // Show this snip's mark in the shot, hide the rest of our UI.
      this.shooting = { target, n };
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
      this.openNote(rect, n);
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

  private openNote(rect: Rect, n: number) {
    const head = h('div', { class: 'note-head' }, h('span', { textContent: `#${n}` }), h('span', { textContent: 'Enter save · Esc discard' }));
    this.noteBox.replaceChildren(head, this.noteText);
    this.noteText.ariaLabel = `Note for #${n}`;
    this.noteText.value = '';
    this.noteBox.style.display = 'block';
    const w = 300;
    const below = rect.y + rect.height + 8;
    const y = below + 120 < innerHeight ? below : Math.max(8, rect.y - 128);
    place(this.noteBox, { x: Math.min(Math.max(8, rect.x), innerWidth - w - 8), y });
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

  private drawMarks(marks: Mark[]) {
    while (this.markPool.length < marks.length) {
      const pair = { mark: h('div', { class: 'mark' }), badge: h('div', { class: 'badge' }) };
      this.markPool.push(pair);
      this.marks.append(pair.mark, pair.badge);
    }
    this.markPool.forEach(({ mark, badge }, i) => {
      const m = marks[i];
      setHidden(mark, !m);
      setHidden(badge, !m);
      if (!m) return;
      placeBox(mark, m.r);
      setStyle(badge, 'transform', `translate(${Math.max(2, m.r.x - 10)}px, ${Math.max(2, m.r.y - 10)}px)`);
      const n = String(m.n);
      if (badge.textContent !== n) badge.textContent = n;
    });
  }

  /** Each frame reads every rect first, then writes, so the page is laid out once per frame, not once per snip. */
  private loop = () => {
    if (!this.active) return;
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
    if (this.crumbsStale && !this.paused) this.renderCrumbs();
    this.crumbsStale = false;
    this.drawMarks(marks);
    setHidden(this.hoverBox, !hover);
    setHidden(this.hoverLabel, !hover);
    if (el && hover) {
      placeBox(this.hoverBox, hover);
      const text = `${descriptor(el)}  ${Math.round(hover.width)}×${Math.round(hover.height)}`;
      if (this.hoverLabel.textContent !== text) this.hoverLabel.textContent = text;
      // Just unhidden, it measured 0×0: estimate from the monospace text so the first frame stays on-screen too.
      const size = labelSize.width ? labelSize : { width: text.length * 7 + 12, height: 20 };
      const at = placeLabel(hover, size, viewportRect());
      setStyle(this.hoverLabel, 'transform', `translate(${at.x}px, ${at.y}px)`);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  // ---------- tray ----------

  private buildTray() {
    const closeBtn = h('button', { class: 'icon', title: 'Close pinpoint on this tab', ariaLabel: 'Close pinpoint on this tab' }, icon('close'));
    const head = h('div', { class: 'tray-head' }, h('span', { class: 'title', textContent: 'pinpoint' }), this.countEl, this.pauseBtn, this.collapseBtn, closeBtn);
    const kbd = (k: string) => h('kbd', { textContent: k });
    // No innerHTML: Trusted Types pages would reject it.
    const hint = h('div', { class: 'hint' }, 'Click to snip · drag for a region · ', kbd('['), ' ', kbd(']'), ' parent/child · hold ', kbd('Space'), ' to use the page · ', kbd('Esc'), ' cancel');
    const newBtn = h('button', { title: 'Start over with an empty batch' });
    const setNewLabel = stackedLabels(newBtn, ['New batch', 'Clear all?']);
    const foot = h('div', { class: 'foot' }, this.statusEl, newBtn, this.sendBtn);
    this.tray.append(head, this.crumbsEl, hint, this.messageEl, this.listEl, foot);

    this.pauseBtn.addEventListener('click', () => {
      this.paused = !this.paused;
      this.renderTray();
    });
    this.collapseBtn.addEventListener('click', (e) => {
      this.setCollapsed(true);
      if (e.detail === 0) this.pill.focus();
    });
    this.pill.addEventListener('click', (e) => {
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
    newBtn.addEventListener('click', () => {
      // Two-step instead of confirm(), which would freeze the page.
      if (this.state?.batch.snips.length && newBtn.dataset.armed !== '1') {
        newBtn.dataset.armed = '1';
        setNewLabel('Clear all?');
        confirmTimer = window.setTimeout(() => {
          delete newBtn.dataset.armed;
          setNewLabel('New batch');
        }, 3000);
        return;
      }
      clearTimeout(confirmTimer);
      delete newBtn.dataset.armed;
      setNewLabel('New batch');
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
    this.layoutTray();
  }

  private layoutTray() {
    this.tray.style.display = this.pos.collapsed ? 'none' : 'flex';
    this.pill.style.display = this.pos.collapsed ? 'flex' : 'none';
    this.positionTray();
  }

  /** Runs whenever the tray or pill changes size too, so a growing tray never slides off-screen. */
  private positionTray() {
    const box = this.pos.collapsed ? this.pill : this.tray;
    place(box, clampToViewport(this.pos, box.getBoundingClientRect(), viewportRect()));
  }

  private renderCrumbs() {
    const el = this.candidate();
    if (!el) {
      this.crumbsEl.replaceChildren(h('span', { class: 'crumbs-msg', textContent: 'Hover an element…' }));
      return;
    }
    const chain: Element[] = [];
    for (let p: Element | null = el; p && p !== document.documentElement && chain.length < 4; p = p.parentElement) chain.unshift(p);
    const parts: Node[] = [];
    chain.forEach((c, i) => {
      if (i) parts.push(h('span', { class: 'sep', textContent: '›' }));
      const d = descriptor(c);
      const b = h('button', { textContent: d, class: c === el ? 'current' : '', title: `Snip ${d}` });
      b.addEventListener('click', () => void this.snip({ kind: 'element', el: c }));
      parts.push(b);
    });
    this.crumbsEl.replaceChildren(...parts);
  }

  private renderTray() {
    const s = this.state;
    const snips = s ? [...s.batch.snips].sort((a, b) => a.n - b.n) : [];
    this.countEl.textContent = snips.length === 1 ? '1 snip' : `${snips.length} snips`;
    this.pauseBtn.ariaPressed = String(this.paused);
    this.pauseBtn.ariaLabel = this.paused ? 'Resume picking' : 'Pause picking';
    this.pauseBtn.title = this.paused ? 'Resume picking' : 'Pause picking (use the page normally)';
    this.pauseBtn.replaceChildren(this.paused ? this.playIcon : this.pauseIcon);
    this.pill.classList.toggle('paused', this.paused);
    this.pill.replaceChildren(h('span', { class: 'dot' }), `pinpoint · ${snips.length}`);
    this.pill.ariaLabel = `Expand pinpoint, ${this.countEl.textContent}${this.paused ? ', paused' : ''}`;
    this.statusEl.replaceChildren(h('span', { class: `dot${s?.daemon ? ' on' : ''}` }), s?.daemon ? 'daemon connected' : 'daemon offline');
    this.statusEl.title = s?.daemon ? '' : 'Run `pinpoint daemon` to store screenshots and enable MCP';
    this.setSendLabel(s?.batch.sentAt ? 'Send again' : 'Send');
    if (s && this.root.activeElement !== this.messageEl) this.messageEl.value = s.batch.message;
    if (!this.paused) this.renderCrumbs();
    else this.crumbsEl.replaceChildren(h('span', { class: 'crumbs-msg', textContent: 'Paused — the page works normally.' }));

    // Don't rebuild the list under the user's cursor while they edit a note.
    const key = JSON.stringify(snips.map((x) => [x.id, x.note, s?.thumbs[x.id] ? 1 : 0, x.screenshot.path ? 1 : 0]));
    if (key === this.listKey || this.listEl.contains(this.root.activeElement)) return;
    this.listKey = key;
    if (!snips.length) {
      this.listEl.replaceChildren(h('div', { class: 'empty', textContent: 'No snips yet. Click anything on the page.' }));
      return;
    }
    this.listEl.replaceChildren(...snips.map((x) => this.renderItem(x)));
  }

  private renderItem(s: Snip): HTMLElement {
    const thumb = h('img', { class: 'thumb', alt: '', src: this.state?.thumbs[s.id] ?? '' });
    const meta = h('div', { class: 'item-meta' }, h('span', { class: 'item-n', textContent: `#${s.n}` }));
    const label = s.kind === 'region' ? 'region' : (s.element?.descriptor ?? '');
    meta.append(h('span', { class: 'item-where', textContent: samePage(s.page.url) ? label : `${new URL(s.page.url).pathname} · ${label}` }));
    if (samePage(s.page.url) && s.element && !resolveSelector(s.element.selector)) meta.append(h('span', { class: 'tag', textContent: 'detached', title: 'The element is not on the page any more' }));
    const note = h('textarea', { value: s.note, placeholder: 'Add a note…', ariaLabel: `Note for #${s.n}` });
    note.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        note.blur();
      }
    });
    note.addEventListener('keydown', blurOnEscape);
    note.addEventListener('change', () => void toBackground({ t: 'snip:note', id: s.id, note: note.value.trim() }));
    const del = h('button', { class: 'icon', title: `Remove #${s.n}`, ariaLabel: `Remove #${s.n}` }, icon('close'));
    del.addEventListener('click', () => void toBackground({ t: 'snip:delete', id: s.id }));
    return h('div', { class: 'item' }, thumb, h('div', { class: 'item-body' }, meta, note), del);
  }

  private async send() {
    if (this.pending) await this.commit();
    if (this.root.activeElement === this.messageEl) await toBackground({ t: 'batch:message', message: this.messageEl.value });
    try {
      const res = await toBackground<SendResult>({ t: 'batch:send' });
      if (res.error) return this.toast(res.error, true);
      if (res.png) {
        const bytes = Uint8Array.from(atob(res.png), (c) => c.charCodeAt(0));
        await navigator.clipboard.write([
          new ClipboardItem({ 'text/plain': new Blob([res.markdown], { type: 'text/plain' }), 'image/png': new Blob([bytes], { type: 'image/png' }) }),
        ]);
        this.toast('Copied the snip and its screenshot (daemon offline).');
      } else {
        await navigator.clipboard.writeText(res.markdown);
        const n = this.state?.batch.snips.length ?? 0;
        this.toast(`Copied ${n} snip${n === 1 ? '' : 's'}. Paste into your agent, or it can call get_latest_batch.`);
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
