---
taucad-ui: minor
---

`Button`'s deprecated size and shape aliases and `nestedActionVariants` are removed, so the size table is the only geometry input.

Breaking:

- `size='icon-sm'` is removed: use `size='icon-dense'`, which draws the same 28px button.
- `size='touch'` and `size='icon-touch'` are removed: use a label or icon size with `controlSize='chrome'`, which draws 44px at phone width.
- `shape='default'` is removed: leave `shape` out.
- `nestedActionVariants` is removed: use `Button variant='nested'`, or the `nestedActionClass` string on a raw element.
