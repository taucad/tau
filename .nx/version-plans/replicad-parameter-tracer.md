---
runtime: minor
esbuild: minor
rolldown: minor
replicad: minor
---

A kernel can ask its bundler for a source transform of project modules. `KernelBundler.bundle(entryPath, { transform })` takes a `KernelSourceTransform`, which rewrites each project script (never a package, a built-in module or a remote import) through a `KernelSourceModule` that carries the bundler's own parser and, when the bundler removed TypeScript or JSX first, a source map back to the project's text. A transformed bundle never reads or writes the cache of untransformed bundles.

`@taucad/esbuild` removes TypeScript and JSX with esbuild and parses with acorn; `@taucad/rolldown` parses with the engine's `parseSync`. Breaking: the module VMs' `bundle(entryPath, signal, globals)` is now `bundle(entryPath, signal, { globals, transform })` (`VmBundleOptions` in `@taucad/esbuild/vm`).

`@taucad/replicad` traces parameters after each delivered build. The build stays the untraced run; the trace replays the rewritten bundle against the operation tier the build filled and runs no cacheable operation. A replay that asks for an operation the build did not run ends with `trace-diverged`; one the tier cannot answer ends with `parity-unavailable`. Every numeric parameter gets a level (`pose`, `first-order` or `structural`) and a reason, with the source site of an escape or a structural test; rotations and translations of delivered shapes by a parameter compile to a pose program. Tracing is on by default; the `parameterTracing: false` kernel option turns it off.
