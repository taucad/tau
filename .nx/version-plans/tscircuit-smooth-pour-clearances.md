---
tscircuit: patch
---

The dark mask border around a copper pour's clearance on the 3D board is smooth. tscircuit writes a round clearance around a plated hole or via as a 32-sided polygon; the board now recognises runs of equal edges turning evenly as a traced arc and redraws them at a 1 µm chord, so the pour edge and the mask over it show no facets. Polygons with sharp corners, such as squares and chamfers, are kept as drawn. Kernel version 1.24.6.
