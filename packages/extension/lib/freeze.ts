/**
 * Holds the page still while the user snips: the hover state stays where it was, hover and move events stop reaching
 * the page (so JS hover menus stay open), and CSS / Web Animations pause.
 *
 * CSS `:hover` follows the pointer, not events, so it can't be blocked. Instead every `:hover` in the page's readable
 * stylesheets is swapped for an attribute that we put on the elements that were hovered. The swap keeps each rule
 * where it was, so the cascade is unchanged, and the real `:hover` stops applying while frozen. Stylesheets from other
 * origins can't be read and keep their live `:hover`.
 */

export const HOVER_ATTR = 'data-pinpoint-hover';
const HOVER = /:hover(?![\w-])/g;

/** Hover and move events that would tell the page the pointer left. */
export const HOVER_EVENTS = ['pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousemove'];
/** The bubbling ones (plus focus moving into our UI), stopped at our host so the page's document listeners don't see them. */
export const OWN_EVENTS = ['pointerover', 'pointerout', 'pointermove', 'mouseover', 'mouseout', 'mousemove', 'focusin', 'focusout'];

function* styleRules(rules: CSSRuleList): Generator<CSSStyleRule> {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      yield rule;
      if (rule.cssRules.length) yield* styleRules(rule.cssRules);
    } else if (rule instanceof CSSImportRule) {
      const rules = rule.styleSheet && readable(rule.styleSheet);
      if (rules) yield* styleRules(rules);
    } else if ('cssRules' in rule) {
      yield* styleRules((rule as CSSGroupingRule).cssRules);
    }
  }
}

function readable(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null; // cross-origin
  }
}

/** The element and its ancestors, crossing shadow boundaries: the chain `:hover` applies to. */
function hoverChain(el: Element): Element[] {
  const chain: Element[] = [];
  for (let n: Node | null = el; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n instanceof Element) chain.push(n);
  return chain;
}

const isTimed = (a: Animation) => a.timeline === document.timeline;

/**
 * Tell the page the pointer moved from `from` to `to` (null: off the page, onto our UI), with the out/leave/over/enter
 * events it missed while frozen, so JS hover state catches up with where the pointer really is.
 */
function moveHover(from: Element | null, to: Element | null) {
  const fromChain = from?.isConnected ? hoverChain(from) : [];
  const toChain = to?.isConnected ? hoverChain(to) : [];
  const leaving = fromChain.filter((el) => !toChain.includes(el));
  const entering = toChain.filter((el) => !fromChain.includes(el)).reverse();
  const fire = (Ctor: typeof MouseEvent, prefix: 'pointer' | 'mouse') => {
    const out = { bubbles: true, cancelable: true, composed: true, relatedTarget: to };
    const over = { ...out, relatedTarget: from };
    if (fromChain[0]) fromChain[0].dispatchEvent(new Ctor(`${prefix}out`, out));
    for (const el of leaving) el.dispatchEvent(new Ctor(`${prefix}leave`, { relatedTarget: to }));
    if (toChain[0]) toChain[0].dispatchEvent(new Ctor(`${prefix}over`, over));
    for (const el of entering) el.dispatchEvent(new Ctor(`${prefix}enter`, { relatedTarget: from }));
  };
  fire(PointerEvent, 'pointer');
  fire(MouseEvent, 'mouse');
}

export class Freeze {
  active = false;
  private rules: { rule: CSSStyleRule; selector: string }[] = [];
  private held: Element[] = [];
  private paused = new Set<Animation>();
  /** Where the page last saw the pointer before freezing: null when that was our UI. */
  private seen: Element | null = null;

  constructor(private isOwn: (a: Animation) => boolean) {}

  /**
   * Freeze with `hovered` (and its ancestors) as the held hover state. `onPage`: the pointer is over the page now,
   * not over our UI.
   */
  start(hovered: Element | null, onPage: boolean) {
    if (this.active) return;
    this.active = true;
    this.seen = onPage ? hovered : null;
    const before = new Set(document.getAnimations());

    this.held = hovered?.isConnected ? hoverChain(hovered) : [];
    for (const el of this.held) el.setAttribute(HOVER_ATTR, '');
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      const rules = readable(sheet);
      if (!rules) continue;
      for (const rule of styleRules(rules)) {
        const selector = rule.selectorText;
        if (!selector.includes(':hover')) continue;
        rule.selectorText = selector.replace(HOVER, `[${HOVER_ATTR}]`);
        if (rule.selectorText !== selector) this.rules.push({ rule, selector });
      }
    }

    // Swapping the hover rules can start transitions (an element that was hovered no longer is, or the reverse).
    // getAnimations() applies the swap first; jump those straight to their end so the frozen frame shows the result.
    for (const a of document.getAnimations()) {
      if (before.has(a) || this.isOwn(a) || !isTimed(a)) continue;
      try {
        a.finish();
      } catch {
        // infinite: pause() below holds it at its start
      }
    }
    this.sweep();
  }

  /** Pause animations that started since the last sweep. Runs every frame while frozen. */
  sweep() {
    if (!this.active) return;
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running' || this.isOwn(a) || !isTimed(a)) continue;
      a.pause();
      this.paused.add(a);
    }
  }

  /** `pointerAt`: the page element under the pointer now, or null when it is over our UI. */
  stop(pointerAt: Element | null) {
    if (!this.active) return;
    this.active = false;
    if (pointerAt !== this.seen) moveHover(this.seen, pointerAt);
    this.seen = null;
    for (const { rule, selector } of this.rules) rule.selectorText = selector;
    this.rules = [];
    for (const el of this.held) el.removeAttribute(HOVER_ATTR);
    this.held = [];
    for (const a of this.paused) if (a.playState === 'paused') a.play();
    this.paused.clear();
  }
}
