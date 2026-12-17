---
image: minor
---

Field pictures march with the viewer's `fieldMarchProfile` through NanoRaster 0.13's `march` input, so a capture draws the surface the viewer draws.

- A step that lands past the surface is bisected back onto it (12 halvings), which removes the dark slits and banding that thin, scooped walls drew in captures.
- A ray that runs out of steps is drawn as surface, as in the viewer, instead of background.
- The step cap is the profile's 256, the hit distance its 0.002 mm and the normal offset its 0.02 mm; relaxation is the profile's 1.4, or 1 for a field whose distance quality is `unknown`.
- A module's `gradient` entry shades the normal. A module with a gradient entry that also defines `gradient` at module scope keeps the four-tap normal: the field contract does not reserve that name.
- The GLB transcoder's version is 20.0.0 and the field transcoder's 2.0.0, so cached pictures render again.
