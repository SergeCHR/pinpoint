# 09: Polish pass on the tray and note box

**What to build:** A set of small craft fixes from the UI review that together make the tray and note box feel finished.

**Blocked by:** 03 (button sizing), 06 (contrast colours used by the focus ring)

**Status:** ready-for-agent

- [ ] The note box header shows both shortcuts ("Enter save · Esc discard"), not only in the placeholder
- [ ] The hover label stays fully inside the viewport for elements at the right edge and for elements taller than the viewport
- [ ] Send ↔ "Send again" and "New batch" ↔ "Clear all?" swap labels without changing button width or shifting neighbours
- [ ] The pill's snip count uses tabular numerals
- [ ] Esc in the batch message or a snip note blurs the field (saving its value), so [ ] and Space work again without clicking
- [ ] Tray text fields show a focus ring consistent with the buttons, not just a 1px border colour change
- [ ] The batch message and each snip note have accessible names that don't rely on the placeholder
