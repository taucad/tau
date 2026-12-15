---
tscircuit: minor
cli: minor
---

tscircuit places a pack model that a footprint string takes by its pads. The pad fit pairs each model pad with the part's pad of the same pin, and those pairs alone now give the model's turn and position. Before, the model was set on its pad centre at the footprinter origin, which is not the pad centre for `to92` and `to220`: TO-92 leads stood 1.6 mm and TO-220 leads 1 mm beside their holes. Both now sit in their holes at every rotation and on the bottom layer. These fitted models also join the post-conversion check: one that misses its copper shows the placeholder body with a `model-misaligned` warning. Building the KiCad pack now fails on an entry whose model does not sit on its own footprint. The kernel cache version is 1.11.0.
