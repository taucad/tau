---
field-core: minor
---

`fieldMarchProfile` holds the field ray-march parameters every renderer of a field uses, so the live viewer and a NanoRaster capture march alike: `maxSteps` (`fieldLimits.defaultSteps`, 256, never lowered to save frame time), `hitDistance` (0.002 mm) and, under `march`, `bisections` (12), `unresolved: 'surface'` (a ray that runs out of steps is drawn as surface), `relaxation` (1.4 safe radii, 1 for a field whose distance quality is `unknown`) and `normalOffset` (0.02 mm). The values are the viewer's current ones.
