---
tscircuit: patch
---

The KiCad pack's footprints are refreshed from kicad-mod-cache (pack 2026.12.3). Rounded through-hole pads keep KiCad's corner radius, and courtyards are closed outlines. Silkscreen circles (a 5 mm LED or radial capacitor body, a buzzer outline, an 0402 LED's polarity dot) are drawn as closed silkscreen paths, because `@tscircuit/core` does not copy a footprint's silkscreen circles; `kicad:` footprints fetched in the online parts mode get the same treatment, and so keep their outlines too.
