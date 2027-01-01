---
brep-lift-core: patch
brep-table-core: patch
replicad: patch
---

A drag of a thin shell goes to the kernel where an arc or a fillet touches the opened face. The offset of such a wall crosses that face at two places, as far from the old edge. Where the kernel's lengthened wall reaches both, it may take the wrong one, and its solid is then not valid. The program drew the right shape, but the release then had no BRep table.

A drag also goes to the kernel where an opened face or a corner cuts the offset of a fillet or an arc that is no ring any more: the tube is as wide as it is far from the axis, or wider. The kernel's border is then a spline, up to 0.001 mm off the circle that was drawn.

A cut that ends within 0.001 mm of the seam of a shell's hollow goes to the kernel, and so does a cone that is flatter than 2e-7 of its length.

A drag goes to the kernel too before a round corner of a shell's hollow comes out of a cut that had removed all of it. The drawing kept a sharp corner there.

The check of a drag against the release takes a plane for the same one when the kernel writes it from behind, with its normal and its `reversed` flag both turned. Such a release no longer demotes the parameter in that check.
