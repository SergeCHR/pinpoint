const NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string | number>;
/** `fill` shapes are painted solid; `stroke` shapes get a round-capped outline of `w` units. */
type Shape = ['fill' | 'stroke', 'path' | 'rect' | 'circle', Attrs] | ['stroke', 'path' | 'rect' | 'circle', Attrs, number];

const SHAPES = {
  pause: [
    ['fill', 'rect', { x: 4, y: 3, width: 3, height: 10, rx: 0.8 }],
    ['fill', 'rect', { x: 9, y: 3, width: 3, height: 10, rx: 0.8 }],
  ],
  play: [['fill', 'path', { d: 'M5 3.2v9.6L12.6 8z' }]],
  freeze: [['stroke', 'path', { d: 'M8 2.25v11.5M3.02 5.13l9.96 5.74M3.02 10.87l9.96-5.74M6.5 2.9 8 4.4l1.5-1.5M6.5 13.1 8 11.6l1.5 1.5' }, 1.4]],
  collapse: [['stroke', 'path', { d: 'M3.5 8h9' }]],
  expand: [['stroke', 'path', { d: 'M9.75 4.5 6.25 8l3.5 3.5' }]],
  copy: [
    ['stroke', 'rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.75 }, 1.5],
    ['stroke', 'path', { d: 'M3.25 10.5a1.25 1.25 0 0 1-1-1.25v-6a1.25 1.25 0 0 1 1.25-1.25h6a1.25 1.25 0 0 1 1.25 1' }, 1.5],
  ],
  send: [['stroke', 'path', { d: 'M8 12.75v-9.5M4.25 7 8 3.25 11.75 7' }, 1.6]],
  close: [['stroke', 'path', { d: 'M4 4l8 8M12 4l-8 8' }]],
  zoom: [
    ['stroke', 'circle', { cx: 7, cy: 7, r: 4.25 }, 1.5],
    ['stroke', 'path', { d: 'M10.25 10.25 13.5 13.5M5.25 7h3.5M7 5.25v3.5' }, 1.5],
  ],
  hand: [
    [
      'stroke',
      'path',
      { d: 'M5.5 8.5V3.75a1 1 0 0 1 2 0V7.5m0-.25v-4.5a1 1 0 0 1 2 0v4.5m0 .25V4.25a1 1 0 0 1 2 0V9.5c0 2.75-1.75 4.75-4.25 4.75-1.6 0-2.6-.7-3.5-2.1L2.4 9.6a1 1 0 0 1 1.6-1.2l1.5 1.6' },
      1.3,
    ],
  ],
  pen: [
    ['stroke', 'path', { d: 'M10.6 2.9a1.6 1.6 0 0 1 2.3 2.3l-7.4 7.4-3 .7.7-3z' }, 1.4],
    ['stroke', 'path', { d: 'M9.5 4l2.5 2.5' }, 1.4],
  ],
  box: [['stroke', 'rect', { x: 2.75, y: 3.75, width: 10.5, height: 8.5, rx: 1.5 }, 1.5]],
  undo: [['stroke', 'path', { d: 'M5.5 3.5 2.75 6.25 5.5 9M3 6.25h6.25a3.5 3.5 0 0 1 0 7H7' }, 1.5]],
  plus: [['stroke', 'path', { d: 'M8 3.5v9M3.5 8h9' }, 1.6]],
  minus: [['stroke', 'path', { d: 'M3.5 8h9' }, 1.6]],
  check: [['stroke', 'path', { d: 'M3.5 8.5l3 3 6-7' }]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof SHAPES;

/** A 16-unit inline SVG icon, hidden from assistive tech. Built with DOM calls: Trusted Types pages reject innerHTML. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'svg-icon');
  for (const [paint, tag, attrs, width = 1.75] of SHAPES[name] as Shape[]) {
    const el = document.createElementNS(NS, tag);
    const paintAttrs: Attrs =
      paint === 'fill'
        ? { fill: 'currentColor' }
        : { fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    for (const [k, v] of Object.entries({ ...attrs, ...paintAttrs })) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}
