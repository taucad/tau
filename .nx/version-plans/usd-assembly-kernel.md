---
usd: minor
runtime: minor
runtime-testing: minor
openrscad: minor
replicad: minor
tscircuit: minor
params: minor
geometry-core: minor
cli: minor
skills: minor
---

`@taucad/usd` opens USDA assemblies whose parts are files of any other kernel: OpenSCAD, Replicad, build123d, STEP, a circuit board and the rest. Each part is built and stored by its own kernel, so opening an assembly again or editing one part does not build the others.

- Kernels get a `models` service (`KernelModels`): resolve, describe and render another file of the project with the kernel that owns it. A compute capability can store each value as it is made.
- `@taucad/openrscad` comes with BOSL2 2.0.747 and a second kernel, `fieldKernel`, for solids given by a formula in a `.field` file.
- A Replicad shape's `material` can be the id of an engineering material, such as `brass-c360`.
- `@taucad/tscircuit` opens a finished circuit saved as `<name>.circuit.json`.
- `@taucad/params` exports `readFormula`, and `@taucad/geometry-core` exports `engineeringMaterials`, `createMeshGlb` and `createCreasedMesh`.
