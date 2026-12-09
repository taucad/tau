---
taucad-ui: patch
---

A standalone text link (`textLinkVariants`, `underline: 'hover'`) also underlines on keyboard focus, so a focused link is marked by more than its focus ring. A joined `ButtonGroup` keeps each end's own radius, the one its size draws, instead of forcing `rounded-lg` on its last segment, so a group of 24 px buttons has matching 24 px corners on both ends.
