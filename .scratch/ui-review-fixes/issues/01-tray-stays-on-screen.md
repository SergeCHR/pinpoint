# 01: Tray stays on-screen as it grows

**What to build:** As snips are added, the tray grows toward its max height. Today its top position is fixed at whatever it was when the tray was short, so the bottom (including Send) can slide below the viewport. The tray and the collapsed pill should re-clamp to the viewport whenever their size changes, not only on activate/resize/drag/collapse.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With the tray at the default position (right edge, vertically centred) on a ~900px-tall window, adding snips until the tray hits its max height keeps the whole tray, including the Send button, inside the viewport with the 8px margin
- [ ] Same holds after dragging the tray near the bottom edge and then adding snips
- [ ] The collapsed pill keeps its 8px edge margin when its count goes from 9 to 10+
- [ ] Removing snips (tray shrinks) does not leave the tray visibly misplaced relative to its saved position
