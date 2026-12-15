---
tscircuit: minor
---

tscircuit's 3D board is closer to a fabricated, assembled board. The solder mask is conformal: over copper it rises from the core face, so trace and pour sides are mask, no copper wall shows along a trace, and the 35 µm ridge is all that shows of the copper. The mask's tone over copper follows its colour: translucent green, red, blue, purple, yellow and custom masks read lighter and warmer over copper, while black and white masks are opaque and keep their colour. The FR-4 edge is a matte pale laminate instead of a gold-like tan. A new board view option, `assembly` (Assembled, the default, or Bare board), puts SAC solder on the pads of placed parts; unpopulated pads keep the finish. Vias are tented by default, unless the via (`tented_on_top`, `tented_on_bottom`, `is_tented`) or the board (`default_via_tented_on_top`, `default_via_tented_on_bottom`) exposes them. The kernel cache version is 1.12.0.
