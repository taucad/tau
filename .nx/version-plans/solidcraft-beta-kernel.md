---
replicad: minor
solidcraft: minor
skills: minor
---

Adds SolidCraft Code as a beta kernel: TSX parts (`<part>`, `<box>`, `<cylinder>`, `<extrude>`, `<revolve>`, booleans, `<hole>` with ISO clearance sizes, counterbores and countersinks, fillets and chamfers by edge selector, linear and polar patterns) with typed parameters, served by `@taucad/replicad` as `solidcraftKernel` (preset `withSolidcraft`) on the same OpenCascade payload. A part's `material` names a PBR material (steel, aluminum, PETG, glass and others) or takes a glTF material, which the glTF export and viewer render. Assemblies, joints, lofts and native escapes report that they are not supported in the beta yet. `@taucad/replicad/dialect` lets a kernel compile its own source language to a Replicad module, and `@taucad/skills` gains the `cad-solidcraft` skill. `@taucad/solidcraft` holds the dialect, lowering and materials, and stays private until its npm name is reserved.
