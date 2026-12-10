/**
 * Accent, oklch(0.58 0.2 37): used only on the page (marks, badges, hover ring) and for the user's ink.
 * The tray chrome stays neutral. The daemon draws marks in the same colour (packages/daemon/src/png.ts).
 */
export const ACCENT = '#d63b00';
/** Text on an accent fill. */
export const ON_ACCENT = '#ffffff';
/** Light-mode tray text over the opaque material (`--mat-strong`), as plain hex for the contrast tests. */
export const LIGHT = { mat: '#fcfcfd', ink: '#1d1d1f', ink2: '#57575c', ink3: '#727277' };
export const DARK = { mat: '#2c2c30', ink: '#f5f5f7', ink2: '#b9b9c2', ink3: '#97979e' };

const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", ui-sans-serif, system-ui, "Segoe UI", sans-serif';
const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';
export const EASE = 'cubic-bezier(.32, .72, 0, 1)';

/** A text field that always shows its bounds: quiet fill and ring at rest, darker ring on hover, accent ring on focus. */
const field = (sel: string) => `
${sel} { width: 100%; resize: none; field-sizing: content; border: 0; background: var(--field-rest); box-shadow: inset 0 0 0 1px var(--field-ring); color: var(--ink); font: 13px/1.38 ${SANS}; outline: none; cursor: text; transition: background-color 120ms ease-out, box-shadow 120ms ease-out; }
@media (hover: hover) { ${sel}:hover { box-shadow: inset 0 0 0 1px var(--field-ring-hover); } }
${sel}:focus { background: var(--field); box-shadow: inset 0 0 0 1px var(--field-ring-hover), 0 0 0 3.5px color-mix(in oklch, var(--acc) 30%, transparent); }`;

export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.layer {
  --acc: ${ACCENT}; --on-acc: ${ON_ACCENT};
  --mat: rgb(248 248 250 / .76); --mat-strong: ${LIGHT.mat};
  --ink: ${LIGHT.ink}; --ink2: rgb(60 60 67 / .86); --ink3: rgb(60 60 67 / .72);
  --sep: rgb(60 60 67 / .13); --fill: rgb(118 118 128 / .12); --fill2: rgb(118 118 128 / .2);
  --field: rgb(255 255 255 / .75); --field-rest: rgb(255 255 255 / .5); --field-ring: rgb(60 60 67 / .2); --field-ring-hover: rgb(60 60 67 / .34);
  --prim: #1d1d1f; --on-prim: #fff; --danger: #d70015; --ok: #248a3d;
  --edge: 0 0 0 .5px rgb(0 0 0 / .14), inset 0 .5px 0 rgb(255 255 255 / .7);
  --shadow: 0 1px 2px rgb(0 0 0 / .06), 0 8px 20px -4px rgb(0 0 0 / .12), 0 24px 48px -12px rgb(0 0 0 / .18);
  position: fixed; inset: 0; pointer-events: none;
  font: 13px/1.38 ${SANS}; letter-spacing: -.003em; color: var(--ink); -webkit-font-smoothing: antialiased;
}
@media (prefers-color-scheme: dark) { .layer {
  --mat: rgb(40 40 44 / .74); --mat-strong: ${DARK.mat};
  --ink: ${DARK.ink}; --ink2: rgb(235 235 245 / .74); --ink3: rgb(235 235 245 / .56);
  --sep: rgb(84 84 88 / .55); --fill: rgb(118 118 128 / .24); --fill2: rgb(118 118 128 / .36);
  --field: rgb(0 0 0 / .24); --field-rest: rgb(0 0 0 / .16); --field-ring: rgb(255 255 255 / .14); --field-ring-hover: rgb(255 255 255 / .24);
  --prim: #f5f5f7; --on-prim: #1d1d1f; --danger: #ff6961; --ok: #30d158;
  --edge: 0 0 0 .5px rgb(255 255 255 / .14), inset 0 .5px 0 rgb(255 255 255 / .12);
} }
@media (prefers-reduced-transparency: reduce) { .layer { --mat: var(--mat-strong); } }
.glass { background: var(--mat); -webkit-backdrop-filter: blur(28px) saturate(180%); backdrop-filter: blur(28px) saturate(180%); box-shadow: var(--edge), var(--shadow); pointer-events: auto; }
.svg-icon { display: block; width: 14px; height: 14px; flex: none; }

/* ---------- on the page ---------- */
.hover, .hover-label, .drag, .mark, .badge { position: fixed; left: 0; top: 0; }
.hover { border-radius: 4px; box-shadow: 0 0 0 1.5px var(--acc); background: color-mix(in oklch, var(--acc) 7%, transparent); }
.hover-label { display: flex; gap: 6px; align-items: baseline; padding: 4px 8px; border-radius: 7px; background: rgb(28 28 30 / .88); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); color: #fff; font: 600 11.5px/1.3 ${MONO}; white-space: nowrap; max-width: 60vw; overflow: hidden; box-shadow: 0 4px 12px rgb(0 0 0 / .18); }
.hover-label span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.hover-label small { flex: none; font: 500 11px/1 ${SANS}; color: rgb(235 235 245 / .7); font-variant-numeric: tabular-nums; }
.drag { display: none; border-radius: 4px; box-shadow: 0 0 0 1.5px var(--acc); background: color-mix(in oklch, var(--acc) 8%, transparent); }
.mark { border-radius: 4px; box-shadow: 0 0 0 2px var(--acc); }
.mark[data-lit] { background: color-mix(in oklch, var(--acc) 12%, transparent); }
.badge { min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--acc); color: var(--on-acc); font: 600 11.5px/20px ${SANS}; text-align: center; white-space: nowrap; font-variant-numeric: tabular-nums; box-shadow: 0 0 0 2px #fff, 0 2px 6px rgb(0 0 0 / .2); }
/* Positioned with the translate property, which applies before scale, so growing doesn't throw the badge across the page.
   The overlay animates the change; a CSS transition here would force a style recalc on every frame's translate write. */
.badge[data-lit] { z-index: 1; scale: 1.35; box-shadow: 0 0 0 2px #fff, 0 3px 9px rgb(0 0 0 / .26); }

/* ---------- controls ---------- */
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; touch-action: manipulation; }
button:focus-visible { outline: 2px solid color-mix(in oklch, var(--acc) 70%, transparent); outline-offset: 1px; }
button.icon { position: relative; flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: var(--ink2); transition: background-color 120ms ease-out, color 120ms ease-out; }
button.icon::before { content: ''; position: absolute; inset: -4px; }
@media (hover: hover) { button.icon:hover { background: var(--fill); color: var(--ink); } }
button.icon:active { background: var(--fill2); }
button.icon:disabled { color: var(--ink3); opacity: .5; cursor: default; background: none; }
button.icon[aria-pressed="true"].freeze { color: var(--acc); background: color-mix(in oklch, var(--acc) 14%, transparent); }
button.stacked { display: inline-grid; place-items: center; }
button.stacked > span { grid-area: 1 / 1; }
button.stacked > .off { visibility: hidden; }
.btn { height: 34px; padding: 0 14px; border-radius: 10px; font-weight: 590; font-size: 13px; transition: transform 100ms ease-out, background-color 120ms ease-out, filter 120ms ease-out; }
.btn:active:not(:disabled) { transform: scale(.97); }
.btn.ghost { color: var(--ink2); }
@media (hover: hover) { .btn.ghost:hover { background: var(--fill); color: var(--ink); } }
.btn.ghost[data-armed] { color: var(--danger); }
.btn.primary { background: var(--prim); color: var(--on-prim); font-variant-numeric: tabular-nums; }
@media (hover: hover) { .btn.primary:hover:not(:disabled) { filter: brightness(1.15); } }
.btn.primary:disabled { opacity: .4; cursor: default; }
textarea::placeholder { color: var(--ink3); }
/* Overlay scrollbars, Apple style: no track, a slim rounded thumb that shows while the pointer is over the box. */
::-webkit-scrollbar { width: 11px; height: 11px; background: transparent; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { border: 3px solid transparent; border-radius: 99px; background: transparent padding-box; }
:hover::-webkit-scrollbar-thumb { background-color: rgb(128 128 128 / .45); }
::-webkit-scrollbar-thumb:hover, ::-webkit-scrollbar-thumb:active { background-color: rgb(128 128 128 / .7); }
@supports not selector(::-webkit-scrollbar) { * { scrollbar-width: thin; scrollbar-color: rgb(128 128 128 / .45) transparent; } }
kbd { font: 500 11px/1 ${SANS}; padding: 3px 6px; border-radius: 5px; background: var(--fill); color: var(--ink); }
.tn { flex: none; display: grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: var(--acc); color: var(--on-acc); font: 600 11.5px/1 ${SANS}; white-space: nowrap; font-variant-numeric: tabular-nums; }

/* ---------- tray ---------- */
.tray { position: fixed; width: 308px; max-height: min(620px, calc(100vh - 16px)); display: flex; flex-direction: column; border-radius: 18px; overflow: hidden; }
/* Entrances run off a class the overlay adds when the box opens and drops when it ends: a lasting animation would
   replay whenever anything display:nones the overlay for a frame. */
.tray.enter { animation: pp-in 340ms ${EASE} both; }
@keyframes pp-in { from { opacity: 0; transform: scale(.94); filter: blur(8px); } }
.tray-head, .foot { flex: none; }
.tray-head { display: flex; align-items: center; gap: 2px; padding: 12px 10px 10px 16px; cursor: grab; user-select: none; }
.tray-head:active { cursor: grabbing; }
.head-text { margin-right: auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.head-title { font-size: 15px; font-weight: 650; letter-spacing: -.016em; font-variant-numeric: tabular-nums; }
.head-sub { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ink2); white-space: nowrap; }
.live { flex: none; width: 6px; height: 6px; border-radius: 50%; background: #30d158; box-shadow: 0 0 0 3px rgb(48 209 88 / .18); }
.live.off { background: var(--ink3); box-shadow: none; }

.list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 6px 4px; display: flex; flex-direction: column; gap: 2px; overscroll-behavior: contain; }
.item { position: relative; flex: none; display: grid; grid-template-columns: max(22px, calc(var(--digits, 1) * 7px + 12px)) minmax(0, 1fr); gap: 5px 8px; padding: 8px 8px 10px 10px; border-radius: 12px; transition: background-color 120ms ease-out; }
@media (hover: hover) { .item:hover { background: var(--fill); } }
.item.new { animation: pp-item 380ms ${EASE} both; }
@keyframes pp-item { from { opacity: 0; transform: translateY(-6px) scale(.98); } }
.item > .tn { align-self: start; justify-self: center; }
.who { min-width: 0; display: flex; flex-direction: column; }
/* Keeps clear of the row actions in the top-right corner. */
.line { display: flex; align-items: center; gap: 6px; min-width: 0; height: 22px; padding-right: 56px; }
.name { flex: 0 1 auto; min-width: 0; line-height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; letter-spacing: -.008em; }
.name.mono { font: 600 12px/22px ${MONO}; letter-spacing: 0; }
.marked { flex: none; display: grid; color: var(--ink3); }
.marked .svg-icon { width: 12px; height: 12px; }
.where { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--ink3); }
.tag { flex: none; font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 5px; background: var(--fill2); color: var(--ink2); }
.sub { display: flex; align-items: center; gap: 6px; min-width: 0; height: 18px; font-size: 11.5px; color: var(--ink3); white-space: nowrap; }
.sub .dims { flex: none; font-variant-numeric: tabular-nums; }
.sub .sep { flex: none; }
.loc { flex: 0 1 auto; min-width: 0; margin: 0 -6px; display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 6px; font: 11px/1 ${MONO}; color: var(--ink3); white-space: nowrap; }
.loc .file { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.loc .ln { flex: none; }
@media (hover: hover) { .loc:hover { background: var(--fill); color: var(--ink); } }
.loc:active { background: var(--fill2); }
.loc[data-done] { justify-content: center; gap: 4px; color: var(--ink); font-family: ${SANS}; }
.loc[data-done] .svg-icon { width: 12px; height: 12px; color: var(--ok); }
.acts { position: absolute; right: 8px; top: 8px; display: flex; gap: 2px; opacity: 0; transition: opacity 120ms ease-out; }
.item:hover .acts, .item:focus-within .acts { opacity: 1; }
@media (hover: none) { .acts { opacity: 1; } }
.acts button.icon { width: 24px; height: 22px; border-radius: 6px; }
.acts button.icon::before { inset: -2px; }
${field('.item > textarea')}
.item > textarea { grid-column: 2; min-height: 28px; max-height: 120px; padding: 5px 8px; border-radius: 7px; }

.empty { padding: 10px 10px 14px; text-align: center; }
.empty b { display: block; font-size: 13px; font-weight: 600; }
.empty p { margin: 4px 0 14px; color: var(--ink2); font-size: 12px; }
.keys { display: grid; grid-template-columns: auto 1fr; gap: 6px 10px; text-align: left; font-size: 12px; color: var(--ink2); max-width: 220px; margin: 0 auto; }
.keys kbd { justify-self: end; }

.foot { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px 10px; box-shadow: 0 -.5px 0 var(--sep); }
${field('.message')}
.message { min-height: 34px; max-height: 96px; padding: 7px 10px; border-radius: 9px; }
.row { display: flex; gap: 6px; }
.row .primary { flex: 1; }
/* Exactly two lines in both states, so the tray never changes size when the daemon comes or goes. */
.daemon-note { height: 32px; overflow: hidden; padding: 0 4px; font-size: 11.5px; line-height: 16px; color: var(--ink3); }
.daemon-note.offline { color: var(--ink2); }
.daemon-note b { font-weight: 600; color: var(--ink); }
.daemon-note code { font: 11px/16px ${MONO}; }
.daemon-note .link { text-decoration: underline; text-underline-offset: 2px; color: var(--ink); }
/* The strip has no room for words: a mark on the expand button, whose name and tooltip say what it means. Out of flow, so the strip keeps its size. */
.expand.offline::after { content: ''; position: absolute; top: 4px; right: 6px; width: 7px; height: 7px; border-radius: 50%; background: var(--danger); box-shadow: 0 0 0 2px var(--mat-strong); }

.pill { position: fixed; flex-direction: column; align-items: center; gap: 2px; width: 40px; padding: 7px 0 4px; border-radius: 20px; cursor: grab; user-select: none; font-variant-numeric: tabular-nums; }
.pill:active { cursor: grabbing; }
.pill.enter { animation: pp-in 300ms ${EASE} both; }
.pill .n { min-width: 22px; height: 22px; margin-bottom: 1px; padding: 0 6px; border-radius: 11px; background: var(--acc); color: var(--on-acc); font-size: 12px; font-weight: 600; line-height: 22px; text-align: center; transition: background-color 160ms ease-out, color 160ms ease-out; }
.pill.paused .n, .pill.empty .n { background: var(--fill2); color: var(--ink2); }
.pill .rule { width: 18px; height: 1px; margin: 3px 0; background: var(--sep); }
.pill button.icon { width: 32px; height: 30px; border-radius: 12px; }
.pill button.icon::before { inset: -1px; }

/* ---------- note popover ---------- */
.note { position: fixed; width: 288px; padding: 10px; border-radius: 16px; }
.note.enter { animation: pp-note 260ms ${EASE} both; }
@keyframes pp-note { from { opacity: 0; transform: scale(.88); filter: blur(4px); } }
.note-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 12px; color: var(--ink2); min-width: 0; }
.note-head span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note textarea { width: 100%; resize: none; field-sizing: content; min-height: 56px; max-height: 180px; padding: 8px 10px; border: 0; border-radius: 9px; background: var(--field); box-shadow: 0 0 0 1px var(--sep); color: var(--ink); font: 13px/1.4 ${SANS}; outline: none; }
.note textarea:focus { box-shadow: 0 0 0 1px var(--sep), 0 0 0 3.5px color-mix(in oklch, var(--acc) 30%, transparent); }
.note-foot { display: flex; justify-content: flex-end; gap: 10px; margin-top: 8px; font-size: 11px; color: var(--ink2); }
.note-foot kbd { padding: 2px 5px; font-size: 10.5px; }

/* ---------- screenshot preview beside the tray ---------- */
.ink { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.ink * { fill: none; stroke: var(--acc); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.peek .ink * { stroke-width: 1.75; }
/* Inside the CSS-scaled canvas the stroke is set per zoom level, so it stays 2.5px on screen. */
.stage .ink * { vector-effect: none; stroke-width: var(--ink-w, 2.5); }
.peek { position: fixed; left: 0; top: 0; width: 236px; padding: 6px; border-radius: 16px; visibility: hidden; opacity: 0; scale: .96; transition: opacity 140ms ease-out, scale 180ms ${EASE}, visibility 0s 180ms; }
/* Slides between rows while shown; on first show it is placed while hidden, where top doesn't transition. */
.peek.show { visibility: visible; opacity: 1; scale: 1; transition: opacity 140ms ease-out, scale 180ms ${EASE}, top 260ms ${EASE}, visibility 0s; }
.shot { position: relative; display: block; width: 224px; height: 150px; border-radius: 10px; overflow: hidden; background: var(--fill); cursor: zoom-in; }
.shot canvas { position: absolute; }
.shot::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 .5px rgb(0 0 0 / .14); pointer-events: none; }
.shot .chip { position: absolute; right: 6px; bottom: 6px; z-index: 1; display: flex; align-items: center; gap: 5px; padding: 4px 8px 4px 6px; border-radius: 7px; background: rgb(28 28 30 / .78); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); color: #fff; font-size: 11px; font-weight: 600; opacity: 0; transition: opacity 120ms ease-out; }
.shot .chip .svg-icon { width: 12px; height: 12px; }
@media (hover: hover) { .shot:hover .chip { opacity: 1; } }
.peek-cap { display: flex; justify-content: space-between; gap: 8px; padding: 6px 4px 2px; font-size: 11.5px; color: var(--ink2); }
.peek-cap span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11px/1.38 ${MONO}; }
.peek-cap span:last-child { flex: none; font-variant-numeric: tabular-nums; }

/* ---------- zoom & mark-up viewer ---------- */
.layer.viewing .hover, .layer.viewing .hover-label { display: none; }
.viewer { position: fixed; inset: 0; display: grid; place-items: center; pointer-events: auto; }
.scrim { position: absolute; inset: 0; background: rgb(0 0 0 / .32); animation: pp-fade 200ms ease-out both; }
.vpanel { position: relative; display: flex; flex-direction: column; width: min(1040px, calc(100vw - 48px)); height: min(720px, calc(100vh - 48px)); border-radius: 20px; overflow: hidden; background: var(--mat-strong); animation: pp-in 300ms ${EASE} both; }
.vpanel:focus { outline: none; }
.vbar { flex: none; display: flex; align-items: center; gap: 10px; padding: 10px 10px 10px 14px; }
.vtitle { min-width: 0; margin-right: auto; display: flex; align-items: baseline; gap: 8px; white-space: nowrap; overflow: hidden; }
.vtitle b { font-size: 14px; font-weight: 650; letter-spacing: -.012em; overflow: hidden; text-overflow: ellipsis; }
.vtitle small { font: 11.5px/1 ${MONO}; color: var(--ink2); overflow: hidden; text-overflow: ellipsis; }
.tools { flex: none; display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 11px; background: var(--fill); }
.tools button.icon { width: 30px; height: 28px; }
.tools button.icon[aria-pressed="true"] { background: var(--mat-strong); color: var(--ink); box-shadow: 0 0 0 .5px rgb(0 0 0 / .08), 0 1px 3px rgb(0 0 0 / .12); }
.tools .btn { height: 28px; padding: 0 10px; font-size: 12px; }
.vsep { width: 1px; height: 16px; margin: 0 3px; background: var(--sep); }
.zl { min-width: 46px; height: 28px; padding: 0 6px; border-radius: 8px; font-size: 12px; font-weight: 590; color: var(--ink2); font-variant-numeric: tabular-nums; }
@media (hover: hover) { .zl:hover { background: var(--fill); color: var(--ink); } }
.vbar > .btn.primary { flex: none; height: 32px; padding: 0 16px; }
.stage { position: relative; flex: 1; margin: 0 10px; border-radius: 12px; overflow: hidden; background: var(--fill); touch-action: none; cursor: grab; }
.stage[data-tool="pen"], .stage[data-tool="box"] { cursor: crosshair; }
.stage.panning { cursor: grabbing; }
.canvas { position: absolute; left: 0; top: 0; transform-origin: 0 0; box-shadow: 0 0 0 .5px rgb(0 0 0 / .14), 0 8px 24px rgb(0 0 0 / .12); }
.canvas canvas { display: block; width: 100%; height: 100%; }
.stage-msg { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; text-align: center; color: var(--ink2); }
.vfoot { flex: none; display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 14px; padding: 10px 14px 12px; font-size: 11.5px; color: var(--ink2); }
.vfoot kbd { padding: 2px 5px; font-size: 10.5px; }

/* ---------- toasts: always rendered (live regions), shown with .show ---------- */
.toast { position: fixed; left: 50%; bottom: 76px; translate: -50% 8px; padding: 10px 16px; border-radius: 14px; font-weight: 500; background: var(--mat); -webkit-backdrop-filter: blur(28px) saturate(180%); backdrop-filter: blur(28px) saturate(180%); box-shadow: var(--edge), var(--shadow); max-width: min(440px, 90vw); opacity: 0; transition: opacity 200ms ease-out, translate 300ms ${EASE}; }
.toast.show { opacity: 1; translate: -50% 0; }
.toast:empty { padding: 0; box-shadow: none; }
.toast.error { box-shadow: var(--edge), inset 0 0 0 1px var(--danger), var(--shadow); }

@keyframes pp-fade { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .tray.enter, .pill.enter, .note.enter, .item.new, .vpanel { animation: pp-fade 200ms ease both; }
  .peek { scale: 1; }
  .peek.show { transition: opacity 140ms ease-out, visibility 0s; }
  .toast { translate: -50% 0; }
}

.layer.passthrough .hover, .layer.passthrough .hover-label { opacity: .3; }
/* visibility, not display: re-showing a display:none box would replay its entrance animation after every snip. */
.layer.capturing .in-shot, .layer.capturing .note, .layer.capturing .hover, .layer.capturing .hover-label, .layer.capturing .drag, .layer.capturing .toast, .layer.capturing .peek, .layer.capturing .viewer { visibility: hidden !important; transition: none !important; }
.layer.clean > * { display: none !important; }
`;
