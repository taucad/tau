---
params: minor
parameters: minor
runtime: minor
jscad: minor
manifold: minor
opencascade: minor
openrscad: minor
picovoxel: minor
replicad: minor
smlib: minor
tscircuit: minor
zoo: minor
---

A model can say what its numbers are. `width: mm(120, [60, 200])` from the new `@taucad/params` is a plain `120` when the model runs, and the parameter manifest now has its unit, range, step and group. `facts` adds worked-out values and rules between parameters. Every JavaScript kernel has the module; OpenSCAD reads the unit from the Customizer comment (`// Outer width (mm)`), and KCL from its number suffixes and `@(min = 60mm, max = 200mm)`. A mistake in what the model says is one warning with its line, and the model still runs.

`ParameterManifest` gains an optional `authoring`: the steps, display units, groups, targets and rules, admitted from the `x-tau-` words of a JSON Schema 2020-12. A model that says nothing about its numbers keeps its manifest and revision as they were. A KCL model whose numbers have a unit suffix now shows its units and descriptions, and no longer lists values worked out from others as parameters, which had no effect when changed.
