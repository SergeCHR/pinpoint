import * as v from 'valibot';

export const SCHEMA_VERSION = 1;

export const Rect = v.object({
  x: v.number(),
  y: v.number(),
  width: v.number(),
  height: v.number(),
});
export type Rect = v.InferOutput<typeof Rect>;

/** top, right, bottom, left in CSS px */
export const Edges = v.tuple([v.number(), v.number(), v.number(), v.number()]);
export type Edges = v.InferOutput<typeof Edges>;

/** A stack frame as the browser reports it (bundled URL). */
export const RawFrame = v.object({
  url: v.string(),
  line: v.number(),
  column: v.number(),
});
export type RawFrame = v.InferOutput<typeof RawFrame>;

/** A frame mapped back to original source through source maps. */
export const SourceLocation = v.object({
  file: v.string(),
  line: v.number(),
  column: v.number(),
});
export type SourceLocation = v.InferOutput<typeof SourceLocation>;

export const ReactInfo = v.object({
  /** Nearest component first. */
  components: v.array(v.string()),
  /** Where the JSX for this element was written, as reported by React (bundled). */
  frame: v.optional(RawFrame),
  /** `frame` resolved through source maps by the daemon. */
  source: v.optional(SourceLocation),
});
export type ReactInfo = v.InferOutput<typeof ReactInfo>;

export const NodeSummary = v.object({
  descriptor: v.string(),
  /** Page coordinates. */
  rect: Rect,
  layout: v.optional(v.string()),
  text: v.optional(v.string()),
});
export type NodeSummary = v.InferOutput<typeof NodeSummary>;

export const AnimationKeyframe = v.object({
  /** 0–1. */
  offset: v.number(),
  /** Easing from this keyframe to the next, when it isn't linear. */
  easing: v.optional(v.string()),
  /** CSS property name → value. */
  values: v.record(v.string(), v.string()),
});
export type AnimationKeyframe = v.InferOutput<typeof AnimationKeyframe>;

/** A CSS transition, CSS animation or Web Animation running on the element (or an ancestor) when it was snipped. */
export const AnimationCapture = v.object({
  kind: v.picklist(['transition', 'animation', 'web-animation']),
  /** The transitioned property, the @keyframes name, or the Web Animation's id. */
  name: v.optional(v.string()),
  /** Descriptor of the ancestor it runs on; absent when it runs on the snipped element itself. */
  on: v.optional(v.string()),
  /** e.g. `::before`. */
  pseudo: v.optional(v.string()),
  /** ms */
  duration: v.number(),
  /** ms */
  delay: v.number(),
  easing: v.string(),
  iterations: v.union([v.number(), v.literal('infinite')]),
  direction: v.string(),
  fill: v.string(),
  playState: v.string(),
  playbackRate: v.optional(v.number()),
  /** How far through the current iteration by time (before easing), 0–1; absent while it is in its delay or after it ended. */
  progress: v.optional(v.number()),
  /** 0-based; only for animations that repeat. */
  iteration: v.optional(v.number()),
  keyframes: v.array(AnimationKeyframe),
});
export type AnimationCapture = v.InferOutput<typeof AnimationCapture>;

export const ElementCapture = v.object({
  selector: v.string(),
  descriptor: v.string(),
  ancestors: v.array(v.string()),
  html: v.string(),
  htmlTruncated: v.boolean(),
  styles: v.record(v.string(), v.string()),
  box: v.object({
    padding: Edges,
    border: Edges,
    margin: Edges,
  }),
  /** Border box, page coordinates. */
  rect: Rect,
  parent: v.optional(NodeSummary),
  siblings: v.object({
    before: v.array(NodeSummary),
    after: v.array(NodeSummary),
  }),
  react: v.optional(ReactInfo),
  /** Animations on the element and its ancestors at the moment of the snip. */
  animations: v.optional(v.array(AnimationCapture)),
});
export type ElementCapture = v.InferOutput<typeof ElementCapture>;

export const RegionMember = v.object({
  selector: v.string(),
  descriptor: v.string(),
  rect: Rect,
  text: v.optional(v.string()),
  react: v.optional(ReactInfo),
});
export type RegionMember = v.InferOutput<typeof RegionMember>;

export const RegionCapture = v.object({
  /** Page coordinates. */
  rect: Rect,
  elements: v.array(RegionMember),
  elementsTruncated: v.boolean(),
});
export type RegionCapture = v.InferOutput<typeof RegionCapture>;

export const PageInfo = v.object({
  url: v.string(),
  title: v.string(),
  viewport: v.object({ width: v.number(), height: v.number() }),
  dpr: v.number(),
  colorScheme: v.picklist(['light', 'dark']),
  scroll: v.object({ x: v.number(), y: v.number() }),
});
export type PageInfo = v.InferOutput<typeof PageInfo>;

/** A mark the user drew over the screenshot, in CSS px from the crop's top-left corner. */
export const InkMark = v.variant('t', [
  v.object({ t: v.literal('pen'), pts: v.array(v.tuple([v.number(), v.number()])) }),
  v.object({ t: v.literal('box'), x: v.number(), y: v.number(), w: v.number(), h: v.number() }),
]);
export type InkMark = v.InferOutput<typeof InkMark>;

/** The daemon draws a snip's marks into this file next to the original PNG. */
export const markedImagePath = (path: string) => path.replace(/\.png$/, '') + '.marked.png';

export const Snip = v.object({
  v: v.literal(SCHEMA_VERSION),
  id: v.string(),
  /** Badge number, 1-based, unique within the batch. */
  n: v.number(),
  kind: v.picklist(['element', 'region']),
  createdAt: v.string(),
  note: v.string(),
  tabId: v.number(),
  page: PageInfo,
  element: v.optional(ElementCapture),
  region: v.optional(RegionCapture),
  screenshot: v.object({
    /** Page coordinates of the cropped area. */
    crop: Rect,
    truncated: v.boolean(),
    /** Absolute path of the PNG, set once the daemon has stored it. */
    path: v.optional(v.string()),
  }),
  ink: v.optional(v.array(InkMark)),
  /** The page was frozen when this was snipped: hover states held, animations paused. */
  frozen: v.optional(v.boolean()),
});
export type Snip = v.InferOutput<typeof Snip>;

export const Batch = v.object({
  v: v.literal(SCHEMA_VERSION),
  id: v.string(),
  createdAt: v.string(),
  message: v.string(),
  snips: v.array(Snip),
  sentAt: v.optional(v.string()),
});
export type Batch = v.InferOutput<typeof Batch>;
