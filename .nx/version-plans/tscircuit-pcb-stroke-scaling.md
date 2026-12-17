---
tscircuit: patch
viewer: patch
---

PCB view strokes scale with zoom. The SVG viewer draws authored strokes at a constant width on screen, as line drawings from mechanical kernels expect; a drawing whose root declares `data-stroke-scaling="physical"` now opts out, so its strokes scale with the geometry. The tscircuit kernel declares it on the PCB view, whose stroke widths are board widths: a 0.1 mm trace is drawn 0.1 mm wide at every zoom, instead of about 3 px. The schematic view keeps constant-width strokes. The kernel version is 1.14.1, so earlier cached PCB views are not reused.
