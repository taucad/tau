# @taucad/tscircuit

[![npm](https://img.shields.io/npm/v/@taucad/tscircuit)](https://www.npmjs.com/package/@taucad/tscircuit)
[![downloads](https://img.shields.io/npm/dm/@taucad/tscircuit)](https://www.npmjs.com/package/@taucad/tscircuit)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/tscircuit)](https://www.npmjs.com/package/@taucad/tscircuit)
[![license](https://img.shields.io/npm/l/@taucad/tscircuit)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

tscircuit EDA kernel for Tau: TSX circuits rendered to 3D boards, schematic and PCB SVG, with BOM, netlist, circuit JSON, Gerber and pick-and-place exports

## Why @taucad/tscircuit?

- **One call composes it** — `tscircuit()` registers this package's capabilities with `defineRuntime`.
- **Role factories** — `tscircuitKernel()` support direct authoring, isolated tests, and whole-role ordering outside plugin expansion.
- **No module-scope work** — backends load in `initialize()` and stay in capability context, one payload per worker.

## Install

```bash
npm i @taucad/tscircuit @taucad/runtime zod
```

`@taucad/runtime` is a required peer — one install must hold one runtime. `zod` is a second required peer. The package vendors its upstream engine and needs no consumer pnpm hook or bundler alias.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { esbuild } from '@taucad/esbuild';
import { tscircuit } from '@taucad/tscircuit';

const runtime = defineRuntime({ plugins: [esbuild(), tscircuit()] });
```

A finished circuit saved as `<name>.circuit.json` opens without running any code. A `.tsx` or `.jsx` file default-exports a board; the kernel evaluates it once with `@tscircuit/core` and keeps
the settled circuit JSON. Its declared views are `board` (GLB, default),
`schematic` (SVG, one selectable instance per sheet), `pcb` (SVG, with a `pinNumbers` option), `assembly` (SVG) and
`breadboard` (SVG):

```tsx
export default () => (
  <board width='20mm' height='20mm'>
    <resistor name='R1' resistance='1k' footprint='0402' pcbX={-4} pcbY={0} />
    <led name='LED1' color='red' footprint='0603' pcbX={4} pcbY={0} />
    <trace from='.R1 > .pin2' to='.LED1 > .anode' />
  </board>
);
```

```typescript
const document = client.open({ source: { path: '/main.tsx' } });
const pcb = document.view('pcb', { options: { pinNumbers: true } });
const outcome = await pcb.rendering();
```

Evaluation is offline: local autorouter, no parts engine, and `fetch` is disabled while the board
evaluates and while the GLB is built, so each attempted URL becomes a `warning` issue naming it. The one
network use is part assets on tscircuit's hosts (the kernel's declared `permissions.network`): 3D models on
its model CDN (`https://modelcdn.tscircuit.com`), and `kicad:` footprints outside the pack below on its KiCad
library cache (`https://kicad-mod-cache.tscircuit.com`, only `/<Library>/<Footprint>.kicad_mod` and its
`.step` model). The board view downloads each distinct model, and evaluation each such footprint, once, from
its canonical URL with no credentials and no referrer, into the project's asset store
(`node_modules/.tau-tscircuit/`, content-addressed), and every later render and runtime reads it from there;
a stored footprint is never requested again, so a change on the mutable cache does not change the board.
Downloads are bounded (15 s and 32 MiB per request, four at a time) and stop when the operation is
cancelled. Any other URL is never requested. The kernel option `parts: 'local'` (Tau's locked acquisition
profile sets it) renders only from what the store already holds; assets added to the store later re-render
the board. A part
whose `cadModel` cannot be loaded (a remote model the store does not hold under `parts: 'local'`, a model on
another host, a VRML-only model, or a model that fails to download or load) renders as a
placeholder body inside its courtyard with one `warning` naming the part, the host and the reason; the
board view never fails because of a model. `data:` URL models load from their own bytes. Tau's
bundled KiCad pack (about a hundred footprints: passives, LEDs, diodes, SOT/TO packages, SOIC, TSSOP, QFN,
QFP and DIP ICs, headers, connectors, crystals, switches and modules; the bodies of chip capacitors, inductors,
resistors and LEDs are Tau's own) gives common parts real 3D bodies offline: plain footprint strings such as `0603`, `soic8`, `sot23`, `qfn32` or `pinrow4` use the matching
KiCad model, and `kicad:` footprints in the pack, such as `kicad:Package_SO/SOIC-8_3.9x4.9mm_P1.27mm`, load
their KiCad footprint and model. Other `kicad:` names load their footprint and STEP model through the
asset store, as tscircuit's own resolver does; a name that is not one library and one footprint, a footprint
the store does not hold under `parts: 'local'` or a failed download leaves the part unplaced with one
`warning` naming the footprint. A STEP model renders only where the host reads STEP, else as a
placeholder body. `jlcpcb:` references produce a `warning` and an unplaced part.

A KiCad model (a `kicad:` footprint's pack or downloaded model) sits in its footprint's frame, its origin on
the footprint origin, as tscircuit's own 3D viewer places it; every model the kernel hands the converter
names its origin, and one that names none keeps its authored origin. A pack model a plain footprint string
takes is placed by its pads: the fit pairs each model pad with the part's pad of the same pin, and those
pairs alone give the model's turn and position, whatever origin footprinter gives the string (`to92`,
`to220`). After conversion the kernel checks every pack model, and each downloaded model, against its part's
copper: where the model passes through the board it
must lie inside the part's drills, and a surface-mount model must have a contact on every pad. A model
that misses its copper renders as the placeholder body with a `model-misaligned` warning giving the
residual in millimetres.

Models and footprints in the project load offline. Importing a `.glb`, `.gltf`, `.obj`, `.stl`, `.step`,
`.stp` or `.kicad_mod` file evaluates to its root-relative project path (`import body from './part.step'`
gives `'/part.step'`), and a `cadModel` path string starting with `./` or `/` names a project file too;
both resolve against the project root. The kernel reads the file from the runtime filesystem, so the
handle keeps only the reference, never the bytes, and each referenced file is a build dependency: editing
it re-renders the board. A path string is seen only when it is a literal in the source. A glTF model must
embed its buffers (`data:` URIs), as the converter does not read sibling files. A missing model renders as
a placeholder body with a `missing-file` warning; an import of a missing file fails the build at the
import. A `.kicad_mod` footprint (`import pads from './part.kicad_mod'`, then `footprint={pads}`, or
the path as a string) places its SMD, plated and non-plated pads and its silkscreen lines; Y is flipped
from KiCad's frame to tscircuit's.

The `schematic` view takes a `theme` option (`light` by default, `dark`, or `engineering` for KiCad's
colours) and the `pcb` view a `palette` option (`fabrication` by default, drawing one side as fabricated in the
board's solder mask colour with gold pads, or `engineering`). The `pcb` view draws the board's edge on a neutral
surround, so overhanging parts and non-rectangular outlines read correctly; `side` picks `top` (default) or `bottom`,
seen from below and mirrored; `layer` shows one copper layer in the engineering palette (`all` by default);
`courtyards`, `paste` and `fabricationNotes` add those layers (fabrication notes are on by default only in the
engineering palette); `pinNumbers` labels pads in an ink that contrasts with the pad. Its SVG carries the board's
`TAU_electrical` document as `<metadata data-tau-electrical="application/json">`, byte for byte the 3D board GLB's,
declares its side and board on the root (`data-tau-side`, `data-tau-board`) and names each drawn element's layer in that
document (`data-tau-layer`); renderers ignore all of it, so the picture is unchanged.
The `assembly` view, offered with a board as `board` and `pcb` are, is the assembly drawing of one side (`side`, `top`
by default or `bottom`, seen from below and mirrored as the `pcb` view mirrors it): only that side's parts and pads,
each part's outline and pin-1 mark from circuit-to-svg's assembly drawing, with its designator and its value (the
schematic's, else the manufacturer part number) over it. It is drawn in the `pcb` view's fabrication colours, on its
surround and at its declared scale, so the viewer's grid and board readout work as on the `pcb` view; labels take the
silkscreen colour when it reaches 4.5:1 against the mask, else a darker or lighter ink, haloed in the mask colour.
The `breadboard` view, offered for any circuit with parts (board or not), builds the circuit's through-hole twin on
solderless breadboards and draws it from above at true size: a BusBoard BB830 (830 tie points, 165.1 × 54.6 mm), or
its 400-point half when the circuit fits, stacking more BB830s for a bigger circuit. Each part takes its breadboard form
whatever its footprint (an 0402 resistor is a quarter-watt axial resistor with its IEC 60062 colour code, a chip of up
to 40 pins is a DIP straddling the channel, a bigger one sits on a breakout board), every leg goes in a hole on the
2.54 mm grid (an LED, disc or electrolytic capacitor or crystal is bent over beside its legs, so both legs show in
their holes), and a jumper wire joins each net's strips and rails (power red, ground black). Wires are routed like
tidy jumpers: straight runs along rows and columns with rounded bends, around bodies, never over a leg or another
wire's end, and never along another wire, so two wires only ever cross at right angles. A battery or supply
stays beside the board and feeds the rails; without one, a ground net and a power net take them by name. The layout
is read back as a netlist and checked against the circuit's own, so a mismatch (or a part with no breadboard form)
is reported as an issue rather than drawn as if right. `labels` (on by default) puts each part's designator and value
beside it and each rail's net at its end. The view declares its scale as the `pcb` view does, so the viewer's grid
and readout measure the real board.
Exports are named `board` (`glb`), `bom` (`csv`), `netlist` (`txt`), and `circuit` (`json`). A board also exports
`gerber` (`zip`): Gerber and Excellon drill files from tscircuit's `circuit-json-to-gerber`, named as KiCad writes them
with Protel extensions (`board-F_Cu.gtl`, `board-In1_Cu.g1`, `board-F_Silkscreen.gto`, `board-Edge_Cuts.gm1`,
`board-PTH.drl`, `board-NPTH.drl`, …), and `pnp` (`csv`): the pick-and-place file from `circuit-json-to-pnp-csv`, one
row per placed part with its position in millimetres, its side and its rotation (counter-clockwise seen from the top,
for both sides). Two exports write CSV, so on a board select them by ID (`bom`, `pnp`); a bare `csv` is ambiguous.
An authored schematic sheet with a unique name keeps its selection across reorder; unnamed or
ambiguous sheets receive evaluation-local IDs and titles marked “current evaluation”; their choices expire on the next evaluation. Parts outside
all sheets produce a warning naming the parts. SVG output is fitted in pixels and carries no
physical units. The GLB builds the board from its copper, finish, solder mask and silkscreen layer geometry.
No board texture is rasterized. Only the outer copper layers show. The mask conforms over the copper and bevels down over its edges, so a
trace reads as a raised ridge, and its colour over copper, laminate and a via's drill is derived from the mask colour by a
light-absorbing layer model (the `green` preset is `#22521f`). Vias are tented and left unplugged unless the circuit says
otherwise, as tscircuit's Gerber exporter plots them, so the mask sinks into each drill. Silkscreen lies on the mask's relief. Silkscreen text, on the board and in the `pcb` view, is drawn from tscircuit's stroke font
at the size, pitch and line weight tscircuit's Gerber exporter plots, with its curves refined; a character the font
lacks (such as `:`) is left out, as it is from the Gerber. The `board` view and export take the runtime's `includeEdges` content, as the
mechanical kernels do: it draws feature edges on the part bodies and the board outline and holes, never on the
copper, mask or silkscreen. Its `markings` option (on by default) draws each IC's, module's and diode's
`manufacturerPartNumber` on its model's flat top face, on one or two lines, shrunk to fit down to a 0.2 mm cap height;
when the whole number does not fit, its longest leading part that ends before a `-`, `/` or space, or at a change
between letters and digits after four characters, and fits (`AP2112K-3.3TRG1` can become `AP2112K`). Text with a character the stroke font
cannot draw is not marked, and a model that prints its own text on its top (as EasyEDA models do) gets no second
marking. A pin-1 dot goes on bodies whose model is generated (KiCad-library and STEP models are
taken to mark pin 1 themselves), except diodes, whose text keeps off their cathode band; reference designators
are never drawn on bodies. Chip resistors of 0603 and larger carry their value code instead (`103` for 10 kΩ, `4R7`, `1022`,
`0` for a jumper); smaller ones are blank, as they are sold.

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export            | Kind            | Use                                                                           |
| ----------------- | --------------- | ----------------------------------------------------------------------------- |
| `tscircuit`       | toolkit factory | package-named authoring factory; presets select capabilities                  |
| `plugin`          | toolkit factory | the same factory under its mechanical name, for loaders that read a fixed key |
| `tscircuitKernel` | kernel factory  | direct `kernels` composition; declares the `parts` option                     |

One preset, `default`, selecting `kernels.default`.

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. This package releases in the
fixed version group with `@taucad/runtime`, so the peer range always matches a published runtime.
See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE). Bundled third-party payloads keep their own licenses.

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/tscircuit)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/tscircuit/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
