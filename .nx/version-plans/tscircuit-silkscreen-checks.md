---
tscircuit: minor
---

A board's silkscreen is checked as it would be fabricated, measured with the stroke font at tscircuit's Gerber metrics. Each problem is a `warning` with its board position in `details.center` and a `details.kind`: a label printed over an exposed pad (`silkscreen-over-pad`), two labels on one side that overlap (`silkscreen-overlap`), text under 0.8 mm or plotted with a line under 0.1 mm (`silkscreen-small-text`), upside-down text (`silkscreen-upside-down`), characters the stroke font lacks (`silkscreen-missing-glyph`) and a placed part whose name no silkscreen text prints (`silkscreen-missing-designator`). The views still draw the silkscreen exactly as the circuit places it.
