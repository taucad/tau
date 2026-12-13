---
tscircuit: minor
geometry-core: minor
---

3D boards show parts in their real finishes. KiCad models' linear STEP colours are decoded back to KiCad's own palette and given its physical finishes (gold and tin metal, black, brown and white bodies), with per-model overrides for the few packs that author colours outside it. LED lenses are water-clear, polished epoxy (KHR_materials_transmission, volume and ior) tinted in the LED's own colour, read from `color` or `wavelength`, including SMD LEDs and generic LED bodies; a MiniMELF body reads as glass. Through-hole axial resistors carry their IEC 60062 colour code (two digits, multiplier and a gold tolerance band, from `resistance`), painted between the body's end caps. Curved parts keep their smooth vertex normals, and the seams where a model's smooth faces meet (a lead's straight run and its bend, a body and its fillet) are welded to one normal while real edges stay sharp. The KiCad pack is retessellated at 0.25 rad, so round rims, caps and domes are visibly rounder (pack 2026.12.2). Generic bodies write linear base colours. `@taucad/geometry-core` adds `linearToSrgb`, the inverse of `srgbToLinear`.
