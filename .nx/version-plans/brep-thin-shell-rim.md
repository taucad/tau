---
brep-lift-core: patch
---

A drag of a thin shell goes to the kernel where an arc or a fillet touches the opened face. The offset of such a wall crosses that face at two places, as far from the old edge. Where the kernel's lengthened wall reaches both, it may take the wrong one, and its solid is then not valid. The program drew the right shape, but the release then had no BRep table.

A drag also goes to the kernel where an opened face or a corner cuts the offset of a fillet or an arc that is no ring any more: the tube is as wide as it is far from the axis, or wider. The kernel's border is then a spline, up to 0.001 mm off the circle that was drawn. An arc whose offset nothing cuts is now drawn for such a wall too.
