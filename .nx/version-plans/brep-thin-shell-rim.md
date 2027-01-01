---
brep-lift-core: patch
---

A drag of a thin shell goes to the kernel where an arc or a fillet touches the opened face. The offset of such a wall crosses that face at two places, as far from the old edge. Where the kernel's lengthened wall reaches both, it may take the wrong one, and its solid is then not valid. The program drew the right shape, but the release then had no BRep table.
