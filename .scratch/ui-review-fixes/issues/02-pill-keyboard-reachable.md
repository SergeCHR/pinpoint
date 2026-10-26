# 02: Keyboard users can reopen the collapsed tray

**What to build:** The collapsed pill is currently a non-focusable element that only responds to pointer events, and the collapsed state persists. A keyboard user who presses Collapse can never get the tray back. Make the pill a real button that can be focused, activated, and announced, while keeping drag-to-move.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The pill is reachable with Tab and has a visible focus ring
- [ ] Enter and Space on the focused pill expand the tray
- [ ] The pill's accessible name includes the snip count (e.g. "Expand pinpoint, 3 snips") and its paused state
- [ ] Dragging the pill with the mouse still moves it without expanding; a click without movement still expands
- [ ] Collapse → reload/re-activate → reopen works using only the keyboard
