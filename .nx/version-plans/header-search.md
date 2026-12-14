---
taucad-ui: patch
---

Every search is a full capsule. A search in a modal surface's header is the one 44px field at phone width, so it matches the 44px X close beside it; every other search (on a page or in a pane) stays 36px, as does the Filter beside it. New `SearchInput` `placement` (`'inline' | 'header'`) and token `--field-header-search-size` set that height. New `HeaderSearch`, `HeaderSearchCommandInput` and `HeaderSearchClose` (`@taucad/ui/components/header-search`) draw every header search as the 44px capsule with a 44px X circle; the picker's open header search now closes with an X instead of a text Cancel. Touch tablets and the desktop are unchanged.
