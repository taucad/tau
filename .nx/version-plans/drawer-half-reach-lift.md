---
taucad-ui: patch
---

A bottom drawer that stops at 50% follows an upward drag with damped resistance and springs back on release, instead of not moving. A drawer whose content outgrows 50% while open keeps its place in every frame: the translate that holds it is committed before vaul's snap transition starts, so it no longer shows at the top for a frame and eases back down.
