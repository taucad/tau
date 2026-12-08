---
tscircuit: minor
geometry-core: minor
---

3D boards show parts in their real finishes. KiCad models' linear STEP colours are decoded back to KiCad's own palette and given its physical finishes (gold and tin metal, black, brown and white bodies), with per-model overrides for the few packs that author colours outside it. LED lenses are translucent (KHR_materials_transmission, volume and ior) in the LED's own colour, read from `color` or `wavelength`, including SMD LEDs and generic LED bodies; a MiniMELF body reads as glass. Curved parts keep their smooth vertex normals, and generic bodies write linear base colours. `@taucad/geometry-core` adds `linearToSrgb`, the inverse of `srgbToLinear`.
