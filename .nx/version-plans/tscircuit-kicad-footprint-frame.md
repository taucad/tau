---
tscircuit: minor
cli: minor
---

tscircuit KiCad models sit on their footprint. A model reached by KiCad name, from Tau's KiCad pack or downloaded from `kicad-mod-cache.tscircuit.com`, is now placed in its footprint's frame with its origin on the footprint origin, as tscircuit's own 3D viewer places it. Before, the converter centred the model's lowest vertices on the footprint origin, which put through-hole leads beside their holes by half their span: DO-41 and DIN0207 by 5.08 mm, the 2×5 header by 5.24 mm, the barrel jack by 6 mm, the 3 mm and 5 mm LEDs by 1.27 mm. Every model the kernel hands the converter now names its origin, and a model that names none keeps its authored origin.

After conversion the kernel checks each KiCad and downloaded model against its part's copper: where the model passes through the board it must lie inside the part's drills, and a surface-mount model must have a contact on every pad. A model that misses its copper shows the placeholder body with one warning in the `model-placeholder` family with the new reason `model-misaligned`, giving the residual in millimetres. Footprinter strings resolved to a pack model by pad fit are not checked yet; `to92` and `to220` still sit 1.6 mm and 1 mm off their holes. The kernel cache version is 1.10.0.
