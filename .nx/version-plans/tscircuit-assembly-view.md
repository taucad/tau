---
tscircuit: minor
---

A board adds the `assembly` view, the assembly drawing of one side beside the schematic and PCB views: each part's outline and pin-1 mark from circuit-to-svg's assembly drawing, with its designator and value (the schematic's, else the manufacturer part number). `side` picks `top` (default) or `bottom`, seen from below and mirrored as the PCB view mirrors it, and only that side's parts and pads are drawn. It uses the PCB view's fabrication colours, surround and declared scale, so the viewer's physical stroke scaling, grid and board readout work on it, and its labels keep at least 4.5:1 against the mask on every preset. A pin-1 mark stays in its outline's corner on a turned part, where the converter had turned it off the outline. Kernel version 1.21.0.
