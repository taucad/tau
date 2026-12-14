---
tscircuit: minor
---

The KiCad pack's RGB 5050 and WS2812B LEDs show a clear epoxy window over the die. `LensAppearance` gains the `window` form: the material it names is the floor of a PLCC cup, which presents as the lead frame, and a clear epoxy fill (`KHR_materials_transmission`, IOR 1.5, volume as deep as the cup) is added above it, just under the package top. The white package and the leads stay opaque. Before, the WS2812B window was an opaque silver floor and the 5050 window an opaque blue disc. `kicadPackVersion` is 2026.12.8.
