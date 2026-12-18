---
tscircuit: patch
---

Assembly view labels on small parts grow toward 0.8 mm, legible at fit zoom, without meeting each other. Each label first fits inside its part, designator above value, as before; a label fitted smaller than 0.8 mm then grows toward it, centred on its part and free to run past the outline, only as far as it stays clear of every other part's label and of every pin-1 mark. Labels grow together in small steps, in designator order within a step, so the layout does not depend on the circuit's part order. Where designator and value cannot reach 0.8 mm together and the designator alone grows larger, the designator is drawn alone and carries the value as `data-tau-value`. No label shrinks below its fitted size, and halo and contrast rules are unchanged. Assembly views are drawn again once, as the kernel version changes. Kernel version 1.23.1.
