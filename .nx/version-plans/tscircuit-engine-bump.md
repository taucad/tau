---
tscircuit: minor
---

The tscircuit engine moves to `@tscircuit/core` 0.0.2513 with its release set (`@tscircuit/props` 0.0.751, `@tscircuit/capacity-autorouter` 0.0.1171, `circuit-json` 0.0.567, `circuit-to-svg` 0.0.463, `circuit-json-to-gltf` 0.0.169 and the rest), so boards written for current tscircuit render as they do upstream: props such as `<autoroutingphase pcbTracePaths>` are no longer dropped. The kernel version is now 1.5, so earlier cached renders are not reused.

- Routing is never gated: the kernel sets `platform.placementDrcChecksDisabled`, so a part that deliberately overhangs the board edge no longer leaves the PCB unrouted. An author's own `drcChecksDisabled` or `placementDrcChecksDisabled` still turns checks off.
- A prop the engine does not support now raises one warning per element type and prop, with the number of components that passed it (`details.kind: 'ignored-prop'`), instead of being ignored silently.
- The newer engine reports design-rule findings the old one did not, such as `pcb_pad_pad_clearance_error` for a via too close to a pad; they are reported as errors, as the engine emits them.
- LEDs keep their KiCad bodies under the footprint names core now writes (`diode0603`, with its default polarity suffix); the KiCad pack is 2026.12.4.
- `builtinDependencies` follows the engine: it adds `@tscircuit/cableprinter`, `@tscircuit/modelprinter`, `@tscircuit/manifold-2d`, `circuit-json-to-gltf` and `earcut`, and drops `@tscircuit/schematic-trace-solver`, `connectivity-map` and `@biomejs/biome`, which the engine no longer imports.
- The bundled engine grows from 1.16 MB to 2.05 MB (brotli).
