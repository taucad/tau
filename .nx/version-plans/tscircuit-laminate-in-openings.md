---
tscircuit: patch
---

The bare laminate around a pad is drawn in the colour of the light its solder mask lets in, not as a pale outline: laminate is translucent, so a narrow clearance shows light that entered through the mask around it, and only an opening millimetres wide shows the laminate's own colour. Openings wider than a pad's clearance are laminate faces of their own (`pcb-laminate-face-top-open-1` and so on), and each side follows its own mask. The colour depends on the mask and the opening's width alone, so another mask colour still builds no geometry. Kernel version 1.24.14.
