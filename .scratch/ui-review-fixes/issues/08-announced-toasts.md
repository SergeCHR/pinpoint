# 08: Screen readers announce toasts

**What to build:** The toast is a status live region that is toggled with display:none, which often prevents announcements, and errors use the same polite region. Keep the toast element rendered at all times, hide it visually instead, and announce errors urgently.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With a screen reader running, "Copied N snips…" is announced politely after Send
- [ ] Failures ("Send failed…", "Snip failed…") are announced immediately as alerts
- [ ] Visually, toasts appear and auto-hide on the same timings as today (3s success, 6s error)
- [ ] The hidden toast never blocks clicks on the page and is excluded from screenshots
