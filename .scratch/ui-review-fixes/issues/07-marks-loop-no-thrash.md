# 07: Snip marks stop thrashing layout every frame

**What to build:** While pinpoint is open, the per-frame loop tears down and rebuilds every mark/badge element, and interleaves position reads with DOM writes, forcing a layout per snip per frame on the host page, even when idle. Restructure so each frame reads all positions first, then writes, reusing mark elements and moving them with transforms.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With ~20 snips on the current page, a DevTools performance trace shows no forced-reflow warnings from the overlay loop
- [ ] Mark/badge elements are not created or destroyed while nothing changes (stable node count while idle)
- [ ] Marks still track their elements during scroll, resize, and page re-renders; detached elements' marks disappear
- [ ] The pending/being-shot mark still appears in the screenshot, and the hover box and label behave as before
