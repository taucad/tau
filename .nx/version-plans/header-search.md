---
taucad-ui: patch
---

Search is the one field that is not 36px at phone width: a page or sheet search is a 44px full capsule again (`--field-search-size` is the chrome size), so it matches the 44px X close or Filter beside it. New `HeaderSearch`, `HeaderSearchCommandInput` and `HeaderSearchClose` (`@taucad/ui/components/header-search`) draw every header search as that capsule with a 44px X circle; the picker's open header search now closes with an X instead of a text Cancel. Touch tablets and the desktop are unchanged.
