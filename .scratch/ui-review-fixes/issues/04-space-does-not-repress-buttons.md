# 04: Space doesn't re-press the last tray button you clicked

**What to build:** After a mouse click on a tray button (Send, Resume, New batch), the button keeps focus. Holding Space to use the page is then treated as a key press on that button, so it re-sends the batch, toggles pause, or arms "Clear all?". Mouse clicks on tray buttons should not leave them focused, so Space goes to page passthrough. Keyboard use of the buttons must keep working.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Click Send, then hold Space: the page becomes usable (passthrough) and the batch is not sent again
- [ ] Click Resume, then hold Space: passthrough works and picking is not paused again
- [ ] Click New batch on a non-empty batch, then press Space: "Clear all?" is not triggered by the key
- [ ] Tabbing to any tray button and pressing Enter or Space still activates it, with the focus ring visible
