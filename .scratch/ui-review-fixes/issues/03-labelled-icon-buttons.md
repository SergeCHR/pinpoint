# 03: Labelled SVG icon buttons with usable hit areas

**What to build:** Pause/resume, collapse, close, and the per-snip remove button render text glyphs (❚❚, ▶, –, ✕). Their text content overrides `title` as the accessible name, so screen readers read glyph names; ▶ can also render as a colour emoji. Replace the glyphs with inline SVG icons (hidden from assistive tech), give each button a proper accessible name, and enlarge the hit area.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A screen reader announces "Pause picking" / "Resume picking", "Collapse", "Close pinpoint on this tab", and "Remove #N"; pause/resume still exposes its pressed state
- [ ] Hovering still shows the existing tooltips
- [ ] All four icons share a consistent size and optical baseline; none render as emoji on any platform
- [ ] Each icon button's hit area is at least 24×24px (visual size may stay smaller)
- [ ] Toggling pause does not change the button's width
