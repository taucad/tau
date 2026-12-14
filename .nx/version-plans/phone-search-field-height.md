---
taucad-ui: patch
---

One field height on a phone: a page or sheet search (`SearchInput controlSize='chrome'`, the sheet header search) is 36px at phone width, as every other field is (44px before). `--field-search-size` is the control size, and a field primitive in a `chrome` slot draws 36px too. Taps still reach 44px through `touch-target`. Touch tablets and the desktop are unchanged.

Also: every `Input` keeps 16px text at phone width under either pointer, a `CommandInput` sits in a tap host so a header can give it touch reach, and a read-only `FieldTrigger` forwards `aria-labelledby` and `aria-describedby`.
