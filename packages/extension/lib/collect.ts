import type { AnimationCapture, AnimationKeyframe, Edges, ElementCapture, NodeSummary, PageInfo, Rect, RegionMember } from '@pinpoint/shared';
import { descriptor, stableClasses, uniqueSelector } from './selector';

/** [property, default]. `null` means always report. Non-default values are what the agent needs to reason about. */
const STYLES: [string, string | null][] = [
  ['display', null],
  ['position', 'static'],
  ['top', 'auto'],
  ['right', 'auto'],
  ['bottom', 'auto'],
  ['left', 'auto'],
  ['z-index', 'auto'],
  ['box-sizing', 'content-box'],
  ['width', null],
  ['height', null],
  ['min-width', 'auto'],
  ['min-height', 'auto'],
  ['max-width', 'none'],
  ['max-height', 'none'],
  ['aspect-ratio', 'auto'],
  ['flex-direction', 'row'],
  ['flex-wrap', 'nowrap'],
  ['justify-content', 'normal'],
  ['align-items', 'normal'],
  ['align-content', 'normal'],
  ['gap', 'normal'],
  ['grid-template-columns', 'none'],
  ['grid-template-rows', 'none'],
  ['grid-auto-flow', 'row'],
  ['flex', '0 1 auto'],
  ['align-self', 'auto'],
  ['justify-self', 'auto'],
  ['order', '0'],
  ['grid-column', 'auto'],
  ['grid-row', 'auto'],
  ['font-family', null],
  ['font-size', null],
  ['font-weight', null],
  ['line-height', null],
  ['letter-spacing', 'normal'],
  ['font-style', 'normal'],
  ['font-variant-numeric', 'normal'],
  ['font-feature-settings', 'normal'],
  ['text-align', 'start'],
  ['text-transform', 'none'],
  ['text-decoration-line', 'none'],
  ['text-overflow', 'clip'],
  ['white-space', 'normal'],
  ['word-break', 'normal'],
  ['overflow-wrap', 'normal'],
  ['vertical-align', 'baseline'],
  ['color', null],
  ['background-color', 'rgba(0, 0, 0, 0)'],
  ['background-image', 'none'],
  ['border-radius', '0px'],
  ['box-shadow', 'none'],
  ['outline-style', 'none'],
  ['opacity', '1'],
  ['filter', 'none'],
  ['backdrop-filter', 'none'],
  ['mix-blend-mode', 'normal'],
  ['overflow-x', 'visible'],
  ['overflow-y', 'visible'],
  ['visibility', 'visible'],
  ['transform', 'none'],
  ['transition', 'all'],
  ['animation-name', 'none'],
  ['object-fit', 'fill'],
  ['cursor', 'auto'],
  ['pointer-events', 'auto'],
];

const POSITION_PROPS = new Set(['top', 'right', 'bottom', 'left']);
const FLEX_CONTAINER = new Set(['flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content']);
const GRID_CONTAINER = new Set(['grid-template-columns', 'grid-template-rows', 'grid-auto-flow']);

export function curatedStyles(el: Element): Record<string, string> {
  const cs = getComputedStyle(el);
  const display = cs.display;
  const isFlex = display.includes('flex');
  const isGrid = display.includes('grid');
  const out: Record<string, string> = {};
  for (const [prop, def] of STYLES) {
    if (POSITION_PROPS.has(prop) && cs.position === 'static') continue;
    if (FLEX_CONTAINER.has(prop) && !isFlex) continue;
    if (GRID_CONTAINER.has(prop) && !isGrid) continue;
    if (prop === 'gap' && !isFlex && !isGrid) continue;
    const val = cs.getPropertyValue(prop).trim();
    if (!val) continue;
    if (def !== null && (val === def || (prop === 'transition' && /^all 0s ease 0s$/.test(val)))) continue;
    out[prop] = val;
  }
  const bw = edgesOf(cs, 'border', '-width');
  if (bw.some((n) => n > 0)) {
    out['border-style'] = cs.borderStyle;
    out['border-color'] = cs.borderColor;
  }
  if (out['outline-style']) {
    out['outline'] = `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`;
    out['outline-offset'] = cs.outlineOffset;
    delete out['outline-style'];
  }
  return out;
}

function edgesOf(cs: CSSStyleDeclaration, prefix: string, suffix = ''): Edges {
  const get = (side: string) => parseFloat(cs.getPropertyValue(`${prefix}-${side}${suffix}`)) || 0;
  return [get('top'), get('right'), get('bottom'), get('left')];
}

export function pageRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
}

export function textOf(el: Element, max = 60): string | undefined {
  const t = ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function layoutOf(el: Element): string | undefined {
  const cs = getComputedStyle(el);
  const bits = [`display:${cs.display}`];
  if (cs.display.includes('flex')) {
    bits.push(`flex-direction:${cs.flexDirection}`);
    if (cs.justifyContent !== 'normal') bits.push(`justify-content:${cs.justifyContent}`);
    if (cs.alignItems !== 'normal') bits.push(`align-items:${cs.alignItems}`);
  }
  if (cs.display.includes('grid') && cs.gridTemplateColumns !== 'none') bits.push(`grid-template-columns:${cs.gridTemplateColumns}`);
  if ((cs.display.includes('flex') || cs.display.includes('grid')) && cs.gap !== 'normal') bits.push(`gap:${cs.gap}`);
  const pad = edgesOf(cs, 'padding');
  if (pad.some((n) => n > 0)) bits.push(`padding:${pad.map((n) => `${n}px`).join(' ')}`);
  return bits.join('; ');
}

function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

export function summarize(el: Element, withLayout = false): NodeSummary {
  return { descriptor: descriptor(el), rect: pageRect(el), text: textOf(el, 40), layout: withLayout ? layoutOf(el) : undefined };
}

function siblings(el: Element, dir: 'previousElementSibling' | 'nextElementSibling', max = 2): NodeSummary[] {
  const out: NodeSummary[] = [];
  let cur = el[dir];
  while (cur && out.length < max) {
    if (isVisible(cur)) out.push(summarize(cur));
    cur = cur[dir];
  }
  return dir === 'previousElementSibling' ? out.reverse() : out;
}

const HTML_LIMIT = 3000;
const TEXT_LIMIT = 80;

function trimClone(node: Element, depth: number): Element {
  const clone = node.cloneNode(false) as Element;
  for (const attr of [...clone.attributes]) {
    if (attr.name === 'class') {
      const kept = stableClasses(node);
      if (kept.length) clone.setAttribute('class', kept.join(' '));
      else clone.removeAttribute('class');
    } else if (attr.name === 'd' || attr.name === 'points' || attr.name.startsWith('data-pinpoint')) {
      if (attr.name.startsWith('data-pinpoint')) clone.removeAttribute(attr.name);
      else clone.setAttribute(attr.name, '…');
    } else if (attr.value.length > 200) {
      clone.setAttribute(attr.name, attr.value.slice(0, 200) + '…');
    }
  }
  if (depth <= 0) {
    if (node.childElementCount) clone.append(document.createComment(` ${node.childElementCount} child elements `));
    else if (node.textContent?.trim()) clone.append(textOf(node, TEXT_LIMIT) ?? '');
    return clone;
  }
  for (const child of node.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = (child as Element).localName;
      if (tag === 'script' || tag === 'style') continue;
      clone.append(trimClone(child as Element, depth - 1));
    } else if (child.nodeType === Node.TEXT_NODE) {
      const t = child.textContent ?? '';
      if (!t.trim()) continue;
      clone.append(t.length > TEXT_LIMIT ? t.slice(0, TEXT_LIMIT) + '…' : t);
    }
  }
  return clone;
}

export function trimmedHtml(el: Element): { html: string; truncated: boolean } {
  const full = el.outerHTML.length;
  for (const depth of [4, 3, 2, 1, 0]) {
    const html = trimClone(el, depth).outerHTML;
    if (html.length <= HTML_LIMIT) return { html, truncated: depth < 4 || html.length < full };
  }
  return { html: trimClone(el, 0).outerHTML.slice(0, HTML_LIMIT) + '…', truncated: true };
}

const ANIMATION_LIMIT = 6;
const KEYFRAME_LIMIT = 10;
const VALUE_LIMIT = 160;
const KEYFRAME_META = new Set(['offset', 'computedOffset', 'easing', 'composite']);
const cssName = (key: string) => (key.startsWith('--') ? key : key === 'cssFloat' ? 'float' : key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
const clip = (s: string) => (s.length > VALUE_LIMIT ? s.slice(0, VALUE_LIMIT - 1) + '…' : s);

function captureAnimation(a: Animation, on?: string): AnimationCapture | undefined {
  const effect = a.effect;
  if (!(effect instanceof KeyframeEffect)) return undefined;
  const timing = effect.getComputedTiming();
  const keyframes: AnimationKeyframe[] = effect.getKeyframes().slice(0, KEYFRAME_LIMIT).map((k, i, all) => {
    const values: Record<string, string> = {};
    for (const [key, val] of Object.entries(k)) if (!KEYFRAME_META.has(key) && val != null) values[cssName(key)] = clip(String(val));
    const easing = i < all.length - 1 && k.easing && k.easing !== 'linear' ? k.easing : undefined;
    return { offset: k.computedOffset, easing, values };
  });
  // A CSS animation's timing function lives on its keyframes; when they all share one, report it as the easing.
  const kfEasings = new Set(keyframes.slice(0, -1).map((k) => k.easing ?? 'linear'));
  let easing = timing.easing ?? 'linear';
  if (easing === 'linear' && kfEasings.size === 1) {
    easing = [...kfEasings][0]!;
    for (const k of keyframes) delete k.easing;
  }
  const kind = a instanceof CSSTransition ? 'transition' : a instanceof CSSAnimation ? 'animation' : 'web-animation';
  const name = a instanceof CSSTransition ? a.transitionProperty : a instanceof CSSAnimation ? a.animationName : a.id;
  const iterations = timing.iterations ?? 1;
  const duration = typeof timing.duration === 'number' ? timing.duration : 0;
  // computedTiming.progress is after the effect's easing, which CSS transitions carry and CSS animations don't (theirs
  // is on the keyframes). Time is the same for both, and the easing is reported alongside it.
  let progress: number | undefined;
  if (timing.progress != null && typeof timing.localTime === 'number' && duration > 0) {
    const inIteration = timing.localTime - (timing.delay ?? 0) - (timing.currentIteration ?? 0) * duration;
    progress = Math.min(1, Math.max(0, inIteration / duration));
  }
  return {
    kind,
    name: name || undefined,
    on,
    pseudo: effect.pseudoElement ?? undefined,
    duration,
    delay: timing.delay ?? 0,
    easing,
    iterations: Number.isFinite(iterations) ? iterations : 'infinite',
    direction: timing.direction ?? 'normal',
    fill: timing.fill ?? 'auto',
    playState: a.playState,
    playbackRate: a.playbackRate === 1 ? undefined : a.playbackRate,
    progress,
    iteration: iterations !== 1 && timing.currentIteration != null ? timing.currentIteration : undefined,
    keyframes,
  };
}

/** Animations on `el` (its pseudo-elements included) and then on each ancestor, nearest first. */
export function captureAnimations(el: Element): AnimationCapture[] {
  const out: AnimationCapture[] = [];
  const own = el.getAnimations({ subtree: true }).filter((a) => (a.effect as KeyframeEffect | null)?.target === el);
  for (const a of own) {
    const c = captureAnimation(a);
    if (c) out.push(c);
  }
  for (let p = el.parentElement; p && p !== document.documentElement && out.length < ANIMATION_LIMIT; p = p.parentElement) {
    for (const a of p.getAnimations()) {
      // An ancestor's finished entrance is history; one still running or held can explain how the element looks.
      if (a.playState === 'finished') continue;
      const c = captureAnimation(a, descriptor(p));
      if (c) out.push(c);
    }
  }
  return out.slice(0, ANIMATION_LIMIT);
}

export function captureElement(el: Element): ElementCapture {
  const cs = getComputedStyle(el);
  const ancestors: string[] = [];
  for (let p = el.parentElement; p && p !== document.body && ancestors.length < 5; p = p.parentElement) {
    ancestors.push(descriptor(p));
  }
  const { html, truncated } = trimmedHtml(el);
  const parent = el.parentElement;
  const animations = captureAnimations(el);
  return {
    selector: uniqueSelector(el),
    descriptor: descriptor(el),
    ancestors,
    html,
    htmlTruncated: truncated,
    styles: curatedStyles(el),
    box: {
      padding: edgesOf(cs, 'padding'),
      border: edgesOf(cs, 'border', '-width'),
      margin: edgesOf(cs, 'margin'),
    },
    rect: pageRect(el),
    parent: parent && parent !== document.documentElement ? summarize(parent, true) : undefined,
    siblings: { before: siblings(el, 'previousElementSibling'), after: siblings(el, 'nextElementSibling') },
    animations: animations.length ? animations : undefined,
  };
}

const REGION_LIMIT = 15;

/** Top-most elements fully inside the region; if none, the smallest element containing it. */
export function regionMembers(region: Rect, isOwn: (el: Element) => boolean): { els: Element[]; truncated: boolean } {
  const inside = (r: Rect) =>
    r.width > 0 && r.height > 0 && r.x >= region.x - 1 && r.y >= region.y - 1 &&
    r.x + r.width <= region.x + region.width + 1 && r.y + r.height <= region.y + region.height + 1;

  const els: Element[] = [];
  let truncated = false;
  const walk = (parent: Element) => {
    for (const child of parent.children) {
      if (isOwn(child)) continue;
      const r = pageRect(child);
      if (inside(r) && isVisible(child)) {
        if (els.length >= REGION_LIMIT) {
          truncated = true;
          return;
        }
        els.push(child);
      } else if (r.width > 0 || getComputedStyle(child).display === 'contents') {
        walk(child);
      }
    }
  };
  walk(document.body);
  if (els.length) return { els, truncated };

  const cx = region.x + region.width / 2 - scrollX;
  const cy = region.y + region.height / 2 - scrollY;
  let container = document.elementsFromPoint(cx, cy).find((e) => !isOwn(e)) ?? null;
  while (container && container !== document.body) {
    const r = pageRect(container);
    if (r.x <= region.x && r.y <= region.y && r.x + r.width >= region.x + region.width && r.y + r.height >= region.y + region.height) break;
    container = container.parentElement;
  }
  return { els: container ? [container] : [], truncated: false };
}

export function captureMember(el: Element): RegionMember {
  return { selector: uniqueSelector(el), descriptor: descriptor(el), rect: pageRect(el), text: textOf(el, 40) };
}

export function pageInfo(): PageInfo {
  return {
    url: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
    dpr: devicePixelRatio,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    scroll: { x: scrollX, y: scrollY },
  };
}
