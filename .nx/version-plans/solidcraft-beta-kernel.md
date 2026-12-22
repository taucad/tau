---
solidcraft: minor
skills: minor
---

Adds SolidCraft Code as a beta kernel: `.tsx` parts that import `solidcraft` run on SolidCraft's own modelling engine, built to WebAssembly, with typed parameters. A part's `material` names a material in SolidCraft's library (steel, aluminum, PETG, glass and others), whose PBR look reaches the viewer and the GLB; parts export as STEP, STL and GLB. `@taucad/skills` gains the `cad-solidcraft` skill. `@taucad/solidcraft` stays private until its npm name is reserved.
