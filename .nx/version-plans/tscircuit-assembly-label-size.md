---
tscircuit: patch
---

Assembly view labels stay readable on small parts: no label is drawn smaller than 0.8 mm. A part too small to hold its designator and value at that size inside its outline shows its designator alone at 0.8 mm, centred on the part and free to run past the outline, with the mask-coloured halo that keeps it at 4.5:1 contrast; its value stays in the SVG on the designator as `data-tau-value`. Parts whose labels fit draw as before. Assembly views are drawn again once, as the kernel version changes. Kernel version 1.23.1.
