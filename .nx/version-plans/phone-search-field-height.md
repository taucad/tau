---
taucad-ui: patch
---

One field height on a phone: a page or sheet search (`SearchInput controlSize='chrome'`, the sheet header search) is 36px at phone width, as every other field is (44px before). `--field-search-size` is the control size, and a field primitive in a `chrome` slot draws 36px too. Taps still reach 44px through `touch-target`. Touch tablets and the desktop are unchanged.
