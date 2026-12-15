---
tscircuit: minor
cli: minor
---

tscircuit draws part markings on the 3D board. A chip, op-amp, transistor or MOSFET whose model has a flat top gets its `manufacturerPartNumber` laser-marked on that face, on one line or broken in two after a `/`, `-` or space, only when it fits at a cap height of 0.35 mm or more; it reads with pin 1 on its left and from its own side on the bottom layer. Light grey ink goes on dark epoxy and dark ink on light or metal tops such as a module's shield. A pin-1 dot is added near pin 1 when the model does not mark pin 1 itself (authored and generic bodies; KiCad models carry a dimple). Connectors, switches and passives are never marked, and reference designators never go on bodies. The new board view option `markings` (Part markings, on by default) turns them off. An authored IC package body drawn in plain grey, such as footprinter's `qfn24_w4_h4_p0.5mm`, now renders as black moulded epoxy with tin terminals. The kernel cache version is 1.12.0.
