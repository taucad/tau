---
tscircuit: patch
---

The schematic is drawn by the very circuit the board was evaluated from, so a design whose code gives other parts on every run (random numbers, the time) shows one circuit in every view and export. The kernel holds the last two evaluated circuits until their schematic is drawn. For an older one, or one restored from a store, the design's code runs again for the schematic alone; when that makes another circuit, the schematic view fails with an issue that says so, and the circuit JSON export gives the evaluated circuit with the same issue. A cancelled request no longer fails another that waits for the same schematic. Most of the 3D board's code now loads with the engine: the toolkit is 18.5 kB.
