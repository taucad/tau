---
runtime: minor
middleware: minor
---

Cache keys are equal wherever the kernel's input is equal, so a parameter revert, a second host and an export after a view change reuse what was already computed.

- `@taucad/runtime`: a kernel may declare `identityOptions(options, build)`, the initialization options one build's keys read given that build's evaluate options. An option it leaves out enters no build, mesh or export key; without it every option is keyed, as before.
- `@taucad/runtime`: a middleware may declare `resolveParameters(input, services)`, which runs before any key is computed (outermost first, before `wrapEvaluate`) and returns the parameters the evaluation receives. A file a middleware declares with `keyedBy: 'parameters'` is watched and revalidated as before, but keyed by its path: its effect is keyed through the resolved parameters. When every enabled evaluate wrapper declares `preservesParameters: true`, the parameters are keyed with the kernel's defaults merged, so an omitted value and its explicit default share a key.
- `@taucad/runtime`: an export key reads the export build's evaluate options in place of the view's render options, and the kernel options that build reads. The capabilities manifest advertises each kernel's evaluate options as `renderCapabilities[kernelId].evaluateOptions` (`{ schema, defaults }`), so a request-scoped export can open its document as the export's own build.
- `@taucad/middleware`: `parameterFileResolver` merges its record in `resolveParameters` and declares it `keyedBy: 'parameters'`, with the same values and errors; it no longer wraps the evaluation. `geometryCache` declares `preservesParameters`.

Every key changes once: a durable store written before this release misses once, and nothing stored is served wrongly.
