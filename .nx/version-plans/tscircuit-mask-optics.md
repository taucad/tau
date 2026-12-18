---
tscircuit: minor
---

The 3D board's solder mask is physically based. Its colour over copper and over a tented via's drill is derived from the mask colour by a Kubelka–Munk absorbing layer (22 µm over laminate, 10 µm over copper, with the Saunderson internal-reflection term) under a satin clear coat, instead of a hand-set tone per preset. The `green` preset is now `#22521f` (34, 82, 31), which also sets the PCB view's fabrication green. Only the outer copper layers are drawn on the board (inner-layer traces were drawn on top), via pads appear only on the outer layers a via reaches, tented vias keep an open drill that the mask sinks into, as tscircuit's Gerber exporter fabricates them, and silkscreen lies on the mask's relief instead of floating in two level slabs.
