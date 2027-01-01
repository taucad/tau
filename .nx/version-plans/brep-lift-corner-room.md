---
brep-lift-core: patch
---

The room that a fillet keeps now counts how far its blends go past a corner. The edges of two blends cross there farther from the corner than the radius (1.41 radii at a right angle), and a single blend runs on along a wall at an angle. The guards took the radius for the limit, and let pass fillets that the kernel cannot build. No such drag was drawn, for the curves at these corners have no rule yet: a parameter's reach and level stay as they are.
