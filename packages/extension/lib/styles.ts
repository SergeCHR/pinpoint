/** Brand orange: page marks, hover outline, and accent text on the dark tray. */
export const ACCENT = '#ff5a1f';
/** Text on an accent fill; white on the accent is only ~3.1:1. */
export const ON_ACCENT = '#09090b';
export const SURFACE = '#18181b';
export const SURFACE_HOVER = '#27272a';
export const FIELD_BG = '#09090b';
export const BORDER = '#3f3f46';
export const TEXT = '#f4f4f5';
export const SECONDARY = '#a1a1aa';
/** Hints, empty states, placeholders: the lowest-contrast text that still passes AA on SURFACE. */
export const MUTED = '#94949c';

export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.layer { position: fixed; inset: 0; pointer-events: none; font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: ${TEXT}; -webkit-font-smoothing: antialiased; }

.hover { position: fixed; left: 0; top: 0; outline: 1.5px solid ${ACCENT}; background: color-mix(in srgb, ${ACCENT} 10%, transparent); border-radius: 2px; }
.hover-label { position: fixed; left: 0; top: 0; padding: 2px 6px; border-radius: 4px; background: ${ACCENT}; color: ${ON_ACCENT}; font: 600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }
.drag { position: fixed; display: none; outline: 1.5px dashed ${ACCENT}; background: color-mix(in srgb, ${ACCENT} 8%, transparent); }

.mark { position: fixed; left: 0; top: 0; outline: 2px solid ${ACCENT}; outline-offset: 1px; border-radius: 2px; }
.badge { position: fixed; left: 0; top: 0; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: ${ACCENT}; color: ${ON_ACCENT}; font: 700 11px/20px ui-sans-serif, system-ui, sans-serif; text-align: center; box-shadow: 0 1px 3px rgb(0 0 0 / .35); }

.note { position: fixed; width: 300px; pointer-events: auto; background: ${SURFACE}; border: 1px solid ${BORDER}; border-radius: 10px; padding: 8px; box-shadow: 0 8px 24px rgb(0 0 0 / .4); }
.note-head { display: flex; justify-content: space-between; color: ${SECONDARY}; font-size: 11px; margin-bottom: 6px; }
.note textarea { width: 100%; min-height: 64px; resize: vertical; }

textarea, input { font: 13px/1.4 ui-sans-serif, system-ui, sans-serif; color: ${TEXT}; background: ${FIELD_BG}; border: 1px solid ${BORDER}; border-radius: 6px; padding: 6px 8px; outline: none; }
textarea:focus, input:focus { border-color: ${ACCENT}; outline: 2px solid ${ACCENT}; outline-offset: 1px; }
textarea::placeholder { color: ${MUTED}; }

button { font: 500 12px/1 ui-sans-serif, system-ui, sans-serif; color: ${TEXT}; background: ${SURFACE_HOVER}; border: 1px solid ${BORDER}; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
button:hover { background: ${BORDER}; }
button:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 1px; }
button.primary { background: ${ACCENT}; border-color: ${ACCENT}; color: ${ON_ACCENT}; }
button.primary:hover { filter: brightness(1.08); }
button.icon { display: inline-grid; place-items: center; flex: none; width: 24px; height: 24px; padding: 0; background: transparent; border-color: transparent; color: ${SECONDARY}; }
.svg-icon { display: block; width: 14px; height: 14px; }
button.stacked { display: inline-grid; }
button.stacked > span { grid-area: 1 / 1; }
button.stacked > .off { visibility: hidden; }
button.icon:hover { color: ${TEXT}; background: ${SURFACE_HOVER}; }
button[aria-pressed="true"] { color: ${ACCENT}; }

.tray { position: fixed; width: 320px; max-height: min(640px, calc(100vh - 16px)); display: flex; flex-direction: column; pointer-events: auto; background: ${SURFACE}; border: 1px solid ${BORDER}; border-radius: 12px; box-shadow: 0 12px 32px rgb(0 0 0 / .45); overflow: hidden; }
.tray-head { display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 10px; border-bottom: 1px solid ${SURFACE_HOVER}; cursor: grab; user-select: none; }
.tray-head:active { cursor: grabbing; }
.title { font-weight: 650; letter-spacing: .01em; }
.count { color: ${SECONDARY}; margin-right: auto; font-variant-numeric: tabular-nums; }
.crumbs { display: flex; align-items: center; gap: 2px; height: 30px; padding: 0 10px; overflow: hidden; border-bottom: 1px solid ${SURFACE_HOVER}; font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: ${SECONDARY}; }
/* Ancestors shrink (much) faster than the current crumb, so it stays readable; each keeps room for its ellipsis. */
.crumbs button { flex: 0 1000 auto; min-width: 2.5em; font: inherit; padding: 1px 4px; border: 0; background: transparent; color: inherit; border-radius: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crumbs-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crumbs button:hover { background: ${SURFACE_HOVER}; color: ${TEXT}; }
.crumbs button.current { flex-shrink: 1; min-width: 0; color: ${ACCENT}; }
.crumbs .sep { flex: none; opacity: .5; }
.hint { padding: 6px 10px; color: ${MUTED}; font-size: 11px; border-bottom: 1px solid ${SURFACE_HOVER}; }
.hint kbd { font: 10px/1 ui-monospace, monospace; padding: 1px 4px; border: 1px solid ${BORDER}; border-radius: 3px; color: ${SECONDARY}; }
.message { margin: 8px 10px 0; min-height: 34px; height: 34px; resize: vertical; }
.list { flex: 1; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
.empty { color: ${MUTED}; text-align: center; padding: 12px 0; }
.item { display: grid; grid-template-columns: 72px 1fr auto; gap: 8px; align-items: start; }
.thumb { width: 72px; height: 48px; object-fit: cover; object-position: top left; border-radius: 4px; border: 1px solid ${BORDER}; background: ${FIELD_BG}; }
.item-body { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.item-meta { display: flex; gap: 6px; align-items: baseline; color: ${SECONDARY}; font-size: 11px; }
.item-n { color: ${ACCENT}; font-weight: 700; }
.item-where { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item > button.icon { margin: -4px -4px 0 0; }
.tag { font-size: 10px; padding: 0 4px; border-radius: 3px; background: ${BORDER}; color: #d4d4d8; }
.item textarea { min-height: 30px; height: 30px; padding: 4px 6px; resize: vertical; font-size: 12px; }
.foot { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-top: 1px solid ${SURFACE_HOVER}; }
.status { margin-right: auto; display: flex; align-items: center; gap: 5px; color: ${SECONDARY}; font-size: 11px; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: ${MUTED}; }
.dot.on { background: #22c55e; }

.pill { position: fixed; display: flex; align-items: center; gap: 6px; padding: 6px 10px; pointer-events: auto; background: ${SURFACE}; border: 1px solid ${BORDER}; border-radius: 999px; box-shadow: 0 6px 18px rgb(0 0 0 / .4); cursor: grab; user-select: none; font: 600 12px/1.4 ui-sans-serif, system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.pill:hover { background: ${SURFACE}; border-color: ${SECONDARY}; }
.pill .dot { background: ${ACCENT}; }
.pill.paused .dot { background: ${MUTED}; }

/* Always rendered (live regions), shown with .show. The layer's pointer-events: none keeps a hidden toast from blocking clicks. */
.toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); padding: 8px 12px; border-radius: 8px; background: ${SURFACE}; border: 1px solid ${BORDER}; box-shadow: 0 6px 18px rgb(0 0 0 / .4); max-width: min(480px, 90vw); opacity: 0; }
.toast.show { opacity: 1; }
.toast:empty { padding: 0; border: 0; box-shadow: none; }
.toast.error { border-color: #ef4444; }

.layer.passthrough .hover, .layer.passthrough .hover-label { opacity: .35; }
.layer.capturing .tray, .layer.capturing .pill, .layer.capturing .note, .layer.capturing .hover, .layer.capturing .hover-label, .layer.capturing .drag, .layer.capturing .toast { display: none !important; }
.layer.clean > * { display: none !important; }
`;
