import type { InkMark, Snip } from '@pinpoint/shared';
import { h, kbd } from './dom';
import { icon, type IconName } from './icons';
import { drawInk, type Ident, inkSvg } from './shots';

type Tool = 'move' | 'pen' | 'box';

export interface ViewerOptions {
  root: ShadowRoot;
  layer: HTMLElement;
  snip: Snip;
  id: Ident;
  shot: Promise<ImageBitmap | null>;
  /** Called after every finished stroke, undo or clear, with the full list. */
  onInk: (ink: InkMark[]) => void;
  onClose: () => void;
}

const MAX_FIT = 4;
const MAX_ZOOM = 8;

/**
 * A modal that shows a snip's screenshot to zoom, pan and mark up. Marks are kept in crop CSS px, the
 * same units as `snip.screenshot.crop`, so the daemon can draw them onto the PNG at its own scale.
 */
export function openViewer(o: ViewerOptions): () => void {
  const { snip, id } = o;
  const cw = snip.screenshot.crop.width;
  const ch = snip.screenshot.crop.height;
  const ink: InkMark[] = structuredClone(snip.ink ?? []);

  const ib = (name: IconName, label: string, title: string) => h('button', { class: 'icon', ariaLabel: label, title }, icon(name));
  const tools: Record<Tool, HTMLButtonElement> = {
    move: ib('hand', 'Move (V)', 'Move (V)'),
    pen: ib('pen', 'Pen (P)', 'Pen (P)'),
    box: ib('box', 'Box (B)', 'Box (B)'),
  };
  const undoBtn = ib('undo', 'Undo last mark', 'Undo (⌘Z)');
  const clearBtn = h('button', { class: 'btn ghost', textContent: 'Clear marks' });
  const outBtn = ib('minus', 'Zoom out', 'Zoom out (−)');
  const inBtn = ib('plus', 'Zoom in', 'Zoom in (+)');
  const zl = h('button', { class: 'zl', title: 'Fit (0)' });
  const done = h('button', { class: 'btn primary', textContent: 'Done' });
  const toolbar = h('div', { class: 'tools', role: 'toolbar', ariaLabel: 'Viewer tools' },
    tools.move, tools.pen, tools.box, h('span', { class: 'vsep' }), undoBtn, clearBtn, h('span', { class: 'vsep' }), outBtn, zl, inBtn);
  const title = h('span', { class: 'vtitle' }, h('b', { textContent: id.name }), h('small', { textContent: [id.descriptor, id.dims].filter(Boolean).join(' · ') }));
  const bar = h('div', { class: 'vbar' }, h('span', { class: 'tn', textContent: String(snip.n) }), title, toolbar, done);

  const canvasBox = h('div', { class: 'canvas' });
  canvasBox.style.width = `${cw}px`;
  canvasBox.style.height = `${ch}px`;
  const svg = inkSvg(cw, ch);
  svg.style.width = '100%';
  svg.style.height = '100%';
  canvasBox.append(svg);
  const stage = h('div', { class: 'stage' }, canvasBox);
  const foot = h('div', { class: 'vfoot' },
    h('span', {}, kbd('⌘'), ' + scroll to zoom'),
    h('span', {}, 'Scroll or hold ', kbd('Space'), ' to pan'),
    h('span', {}, kbd('P'), ' pen · ', kbd('B'), ' box · ', kbd('V'), ' move'),
    h('span', {}, kbd('esc'), ' Done'));
  const panel = h('div', { class: 'vpanel', tabIndex: -1, role: 'dialog', ariaModal: 'true', ariaLabel: `Screenshot of #${snip.n}` }, bar, stage, foot);
  const scrim = h('div', { class: 'scrim' });
  const v = h('div', { class: 'viewer' }, scrim, panel);
  o.layer.append(v);
  o.layer.classList.add('viewing');

  void o.shot.then((bmp) => {
    if (!v.isConnected) return;
    if (!bmp) {
      stage.append(h('div', { class: 'stage-msg', textContent: 'The screenshot is not available. It is stored by the daemon, which is not running.' }));
      return;
    }
    const c = h('canvas', { width: bmp.width, height: bmp.height });
    c.getContext('2d')?.drawImage(bmp, 0, 0);
    canvasBox.prepend(c);
  });

  let z = 1;
  let tx = 0;
  let ty = 0;
  let fitZ = 1;
  let tool: Tool = ink.length ? 'move' : 'pen';
  let space = false;

  const apply = () => {
    canvasBox.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
    svg.style.setProperty('--ink-w', String(2.5 / z));
    zl.textContent = `${Math.round(z * 100)}%`;
  };
  const fit = () => {
    fitZ = Math.min((stage.clientWidth - 48) / cw, (stage.clientHeight - 48) / ch, MAX_FIT);
    z = fitZ;
    tx = (stage.clientWidth - cw * z) / 2;
    ty = (stage.clientHeight - ch * z) / 2;
    apply();
  };
  const zoomAt = (f: number, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) => {
    const nz = Math.min(Math.max(z * f, Math.min(fitZ, 1) / 2), MAX_ZOOM);
    tx = cx - ((cx - tx) * nz) / z;
    ty = cy - ((cy - ty) * nz) / z;
    z = nz;
    apply();
  };
  const setTool = (t: Tool) => {
    tool = t;
    stage.dataset.tool = t;
    for (const [k, b] of Object.entries(tools)) b.ariaPressed = String(k === t);
  };
  const sync = (changed: boolean) => {
    drawInk(svg, ink);
    undoBtn.disabled = !ink.length;
    clearBtn.hidden = !ink.length;
    if (changed) o.onInk(structuredClone(ink));
  };
  const undo = () => {
    if (!ink.length) return;
    ink.pop();
    sync(true);
  };

  const close = () => {
    v.remove();
    o.layer.classList.remove('viewing');
    removeEventListener('resize', fit);
    o.onClose();
  };

  setTool(tool);
  sync(false);
  fit();
  addEventListener('resize', fit);

  scrim.addEventListener('click', close);
  done.addEventListener('click', close);
  for (const [k, b] of Object.entries(tools)) b.addEventListener('click', () => setTool(k as Tool));
  undoBtn.addEventListener('click', undo);
  clearBtn.addEventListener('click', () => {
    ink.length = 0;
    sync(true);
    // The button hides itself; keep keyboard focus inside the dialog.
    panel.focus({ preventScroll: true });
  });
  inBtn.addEventListener('click', () => zoomAt(1.5));
  outBtn.addEventListener('click', () => zoomAt(1 / 1.5));
  zl.addEventListener('click', fit);

  v.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (!stage.contains(e.target as Node)) return;
      const sr = stage.getBoundingClientRect();
      // Clamp each event: a mouse wheel notch is ~100, a trackpad pinch a few units.
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-Math.min(Math.max(e.deltaY, -40), 40) * 0.01), e.clientX - sr.left, e.clientY - sr.top);
      else {
        tx -= e.deltaX;
        ty -= e.deltaY;
        apply();
      }
    },
    { passive: false },
  );

  // Draw in crop coordinates; pan with the Move tool, Space, or the middle button.
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    const sr = stage.getBoundingClientRect();
    const at = (ev: PointerEvent): [number, number] => [(ev.clientX - sr.left - tx) / z, (ev.clientY - sr.top - ty) / z];
    const start = { x: e.clientX, y: e.clientY, tx, ty };
    const p0 = at(e);
    const mode = space || e.button === 1 || tool === 'move' ? 'pan' : tool;
    let mark: InkMark | null = null;
    if (mode === 'pan') stage.classList.add('panning');
    else {
      mark = mode === 'pen' ? { t: 'pen', pts: [p0] } : { t: 'box', x: p0[0], y: p0[1], w: 0, h: 0 };
      ink.push(mark);
    }
    const move = (ev: PointerEvent) => {
      if (!mark) {
        tx = start.tx + ev.clientX - start.x;
        ty = start.ty + ev.clientY - start.y;
        apply();
        return;
      }
      const p = at(ev);
      if (mark.t === 'pen') {
        const last = mark.pts[mark.pts.length - 1]!;
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) * z < 2) return;
        mark.pts.push(p);
      } else Object.assign(mark, { x: Math.min(p0[0], p[0]), y: Math.min(p0[1], p[1]), w: Math.abs(p[0] - p0[0]), h: Math.abs(p[1] - p0[1]) });
      drawInk(svg, ink);
    };
    const up = () => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', up);
      stage.classList.remove('panning');
      if (!mark) return;
      // A click without a drag leaves no mark.
      const empty = mark.t === 'pen' ? mark.pts.length < 2 : mark.w * z < 4 || mark.h * z < 4;
      if (empty) ink.pop();
      sync(!empty);
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  });

  v.addEventListener('keydown', (e) => {
    // The viewer owns the keyboard while it is open; nothing reaches the page or the picker.
    e.stopPropagation();
    const k = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    const onButton = (e.target as Element).closest('button');
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (mod && k === 'z') {
      e.preventDefault();
      undo();
    } else if (mod || e.altKey) {
      return;
    } else if (e.key === ' ' && !onButton) {
      e.preventDefault();
      space = true;
      stage.classList.add('panning');
    } else if (k === 'v' || k === 'p' || k === 'b') {
      setTool(({ v: 'move', p: 'pen', b: 'box' } as const)[k]);
    } else if (e.key === '+' || e.key === '=') {
      zoomAt(1.5);
    } else if (e.key === '-') {
      zoomAt(1 / 1.5);
    } else if (e.key === '0') {
      fit();
    } else if (e.key === 'Tab') {
      const f = [...v.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([hidden])')];
      const i = f.indexOf(o.root.activeElement as HTMLButtonElement);
      if (e.shiftKey ? i <= 0 : i === f.length - 1) {
        e.preventDefault();
        f[e.shiftKey ? f.length - 1 : 0]?.focus();
      }
    }
  });
  v.addEventListener('keyup', (e) => {
    e.stopPropagation();
    if (e.key === ' ') {
      space = false;
      stage.classList.remove('panning');
    }
  });
  panel.focus({ preventScroll: true });
  return close;
}
