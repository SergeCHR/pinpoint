# 06: Text contrast passes AA

**What to build:** White text on the orange accent measures ~3.1:1 (badges, hover label, Send button). The muted grey used for hint, empty-state, and placeholder text on the dark tray is ~3.7:1. Both fail AA at these small sizes. Introduce a text-on-accent colour (dark text on the accent, or a darker accent fill for text-bearing surfaces) and raise the muted text colour.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Badge numbers, the hover label, and the primary (Send) button text are ≥ 4.5:1 against their background
- [ ] Hint row, empty state, and textarea placeholders are ≥ 4.5:1 against the tray background
- [ ] Accent-coloured text on the dark tray (snip numbers, current crumb, pressed state) still passes
- [ ] The snip marks and hover outline on the page keep the existing brand orange
