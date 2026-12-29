---
scalar-core: minor
brep-table-core: minor
---

How fast a build changes with its parameters, without a kernel. `massRates` in the new `@taucad/brep-table-core/rates` entry reads a parametric artifact and gives the rates of volume, mass and balance point by each parameter, with how far each parameter can go before the program stops holding. A parameter at a corner, or on the edge of what the program holds for, gives each side its own answer; one that the program does not follow gives `none` with the reason, never 0. `scalarRates`, `pullScalarRates` and `scalarReach` in `@taucad/scalar-core` do the same for the registers of a program.
