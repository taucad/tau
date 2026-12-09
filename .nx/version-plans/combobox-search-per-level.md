---
taucad-ui: minor
---

`ComboBoxResponsive` searches per level (Mobile UI Policy, OP91). A level shows a search control only when its subtree holds more than 8 searchable items; in a drawer that control is a magnifier in the header, which opens a focused field with Cancel, and in a popover it is the inline field.

- `isSearchEnabled` takes `boolean | 'auto'` and defaults to `'auto'`: on above `comboBoxSearchThreshold` (8) items across the open level and every level below it, off otherwise. A paged list (`onLoadMore`) always searches under `'auto'`. `true` and `false` force it as before. Breaking: a picker that set nothing used to search always; give it `isSearchEnabled` to keep a field on a short list.
- `ComboBoxSubView` gains `subViews`, so a sub-view can open its own sub-views, and `isSearchEnabled?: false`, which hides that level's own field. Its items still count toward the levels above and are found from their searches.
- A search lists the open level's matches first, then each sub-view's matches under the sub-view's `title`, depth first, each item once. The first match is highlighted, so Enter chooses it.
- In a drawer, a nested level's Back is a header button (`Back to <title>`), not a list row. Escape closes an open search before it steps back or closes.
- New entry `@taucad/ui/components/combobox-search`: `resolveSearchEnabled`, `countSearchableItems`, `comboBoxSearchThreshold`, and `ComboBoxSearchHeader` and `ComboBoxBackAction` for a drawer header built outside `ComboBoxResponsive`.
