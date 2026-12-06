---
taucad-ui: patch
---

A text link (`Button` or `buttonVariants` with `size='text'` or `size='inline'`) draws its 24 px touch floor as a capsule at phone width: `max-md:shape-round`, so its full radius carries `corner-shape: round` (Mobile UI Policy, Rule 3). From `md` up its corners are unchanged.
