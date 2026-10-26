import type { Rect } from '@pinpoint/shared';

export interface Size {
  width: number;
  height: number;
}

export const EDGE_MARGIN = 8;

/** Top-left for a box centred on `centre` (fractions of the viewport), kept `EDGE_MARGIN` inside it. */
export function clampToViewport(centre: { x: number; y: number }, box: Size, vp: Size): { x: number; y: number } {
  const clamp = (c: number, size: number, max: number) => Math.max(EDGE_MARGIN, Math.min(c * max - size / 2, max - size - EDGE_MARGIN));
  return { x: clamp(centre.x, box.width, vp.width), y: clamp(centre.y, box.height, vp.height) };
}

const LABEL_GAP = 2;
const LABEL_MARGIN = 4;

/** Where the hover label goes for `target` (viewport px): above, else below, else inside its top edge; never off-screen. */
export function placeLabel(target: Rect, label: Size, vp: Size): { x: number; y: number } {
  const x = Math.max(LABEL_MARGIN, Math.min(target.x, vp.width - label.width - LABEL_MARGIN));
  const above = target.y - label.height - LABEL_GAP;
  const below = target.y + target.height + LABEL_MARGIN;
  let y: number;
  if (above >= LABEL_MARGIN) y = above;
  else if (below + label.height <= vp.height - LABEL_MARGIN) y = below;
  else y = target.y + LABEL_MARGIN;
  return { x, y: Math.max(LABEL_MARGIN, Math.min(y, vp.height - label.height - LABEL_MARGIN)) };
}
