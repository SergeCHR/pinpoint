import type { Edges, ElementCapture, NodeSummary, PageInfo, Rect, RegionMember } from '@pinpoint/shared';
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

export function captureElement(el: Element): ElementCapture {
  const cs = getComputedStyle(el);
  const ancestors: string[] = [];
  for (let p = el.parentElement; p && p !== document.body && ancestors.length < 5; p = p.parentElement) {
    ancestors.push(descriptor(p));
  }
  const { html, truncated } = trimmedHtml(el);
  const parent = el.parentElement;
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
