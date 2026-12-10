---
bundler-core: minor
esbuild: minor
rolldown: minor
runtime: minor
tscircuit: minor
---

tscircuit boards can use 3D models and footprints that live in the project. Importing a `.glb`, `.gltf`, `.obj`, `.stl`, `.step`, `.stp` or `.kicad_mod` file evaluates to its root-relative project path instead of failing, and a `cadModel` path string such as `'./part.obj'` or `'/models/part.step'` resolves against the project root. The tscircuit kernel reads the file from the project filesystem with network access still off, the native handle keeps only the reference, and editing the file re-renders the board. A model the project does not have renders as a placeholder with a `missing-file` warning, and an import of a missing file is a build error at the import naming the path. An imported `.kicad_mod` used as `footprint` places its pads, holes and silkscreen through a new `footprintFileParserMap.kicad_mod` parser. The tscircuit kernel version is now 1.6.0, so cached tscircuit renders rebuild.

`@taucad/bundler-core` adds the `url` source intent and exports `projectReferenceExtensions`, `isProjectReferencePath` and `projectFileReference`. The esbuild and rolldown bundlers emit a referenced file as its path string and report it in the new optional `BundleResult.referencedPaths`. `@taucad/runtime` keeps those files keyed by content in a bundle-identity build key, since the bundle names them but does not hold their bytes.
