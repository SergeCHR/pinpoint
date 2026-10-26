# 05: The breadcrumb row keeps one height

**What to build:** The breadcrumb row wraps when descriptors are long (id + up to 3 classes + test id, four crumbs deep). It updates on every new hover target, so the hint, message box, and snip list jump up and down many times a second while you move the mouse. Keep the row a single fixed-height line that truncates the leading crumbs and keeps the current one readable.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Hovering across elements with long Tailwind-style class lists never changes the crumb row's height
- [ ] Nothing below the crumb row moves while hovering
- [ ] The current (deepest) crumb stays fully visible where possible; ancestors truncate with an ellipsis first
- [ ] Each crumb remains clickable to snip that element, and its full descriptor is available on hover
- [ ] "Hover an element…" and the paused message fit in the same height
