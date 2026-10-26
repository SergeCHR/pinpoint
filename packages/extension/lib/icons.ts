const NS = 'http://www.w3.org/2000/svg';

type Shape = ['path', string, 'fill' | 'stroke'] | ['rect', number, number, number, number];

const SHAPES = {
  pause: [
    ['rect', 4, 3, 3, 10],
    ['rect', 9, 3, 3, 10],
  ],
  play: [['path', 'M5 3.2v9.6L12.6 8z', 'fill']],
  collapse: [['path', 'M3.5 8h9', 'stroke']],
  close: [['path', 'M4 4l8 8M12 4l-8 8', 'stroke']],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof SHAPES;

/** A 16-unit inline SVG icon, hidden from assistive tech. Built with DOM calls: Trusted Types pages reject innerHTML. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'svg-icon');
  for (const shape of SHAPES[name] as Shape[]) {
    const el = document.createElementNS(NS, shape[0]);
    if (shape[0] === 'rect') {
      const [, x, y, width, height] = shape;
      Object.entries({ x, y, width, height, rx: 0.8, fill: 'currentColor' }).forEach(([k, v]) => el.setAttribute(k, String(v)));
    } else {
      el.setAttribute('d', shape[1]);
      if (shape[2] === 'fill') el.setAttribute('fill', 'currentColor');
      else Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round' }).forEach(([k, v]) => el.setAttribute(k, v));
    }
    svg.append(el);
  }
  return svg;
}
