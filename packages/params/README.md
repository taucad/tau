# @taucad/params

[![npm](https://img.shields.io/npm/v/@taucad/params)](https://www.npmjs.com/package/@taucad/params)
[![license](https://img.shields.io/npm/l/@taucad/params)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Say what the numbers of a CAD model are: millimetres or degrees, how far each may go, what must hold between them.

## Why @taucad/params?

- **A number stays a number.** `mm(100, [80, 160])` is `100` when the model runs, in Tau or anywhere else. The unit and the range are read from the source.
- **One document for every language.** TypeScript, OpenSCAD, KCL and Python models give the same JSON Schema 2020-12, so an app or an agent reads one thing.
- **Mistakes are said once, in words.** A range written backwards, a mass compared with a length or a misspelt parameter gives one sentence with the line and what to write.
- **Proved.** The rules for units, limits and order are proved in Lean (`specs/lean/Params.lean`), and the code is checked against the proved model.

## Install

```bash
npm i @taucad/params
```

A model in Tau needs no install: every JavaScript kernel has the module.

## Quick start

```typescript
import { count, mm, oneOf } from '@taucad/params';

export const defaultParams = {
  // Outer width
  width: mm(120, [60, 200]),
  // Wall thickness
  wall: mm(2.4, [1.2, 6], { step: 0.1 }),
  // Number of holes in the floor
  holes: count(6, [0, 12]),
  /* [Look] */
  // Finish
  finish: oneOf('matte', ['matte', 'gloss']),
};

export const facts = (p = defaultParams) => ({
  'room inside': p.width - 2 * p.wall,
  'holes leave a floor': p.holes * 12 <= p.width - 2 * p.wall,
});
```

The comment above a parameter is its description, and `/* [Look] */` starts a group. A line of `facts` with a comparison is a rule; any other line is a worked-out value.

Inside a model lengths are millimetres, angles degrees, masses grams and volumes mm³, so `inch(2)` is `50.8`. The document keeps inches as the unit to show.

## Reading a model

```typescript
import { createParameterDocument } from '@taucad/params/document';
import { readTypeScript } from '@taucad/params/typescript';

const source = "import { mm } from '@taucad/params';\nexport const defaultParams = { width: mm(120, [60, 200]) };";
const { reading } = readTypeScript(source, 'main.ts');
const { schema, defaults, problems } = createParameterDocument(reading);
```

Nothing in the model runs. `schema` is a JSON Schema 2020-12 with `x-ogc-unit`, `x-ogc-definition` and these words:

| Word                 | On         | Says                                                                             |
| -------------------- | ---------- | -------------------------------------------------------------------------------- |
| `x-tau-step`         | a number   | how far one step of a slider goes                                                |
| `x-tau-display-unit` | a number   | the unit to show it in, when the model uses another                              |
| `x-tau-group`        | a field    | the heading it belongs under                                                     |
| `x-tau-changes`      | a field    | what the author means it to change: `count`, `shape`, `position` or `look`       |
| `x-tau-target`       | a number   | a wanted result, such as a mass, and the parameter that may change to reach it   |
| `x-tau-facts`        | the object | worked-out values and rules, each a formula such as `["-", ["p", "width"], ...]` |

OpenSCAD needs no module. Its Customizer comments are read, with the unit in brackets at the end of the line above:

```openscad
// Outer width (mm)
width = 120; // [60:200]
// Room inside (mm)
inside = width - 10;
assert(inside > 40, "the bolts fit");
```

A Python model imports the same words from `taucad.params`, which Tau's Python kernels have:

```python
from dataclasses import dataclass
from taucad.params import mm


@dataclass(frozen=True)
class Params:
    # Outer width
    width: float = mm(120, (60, 200), step=1)


def facts(p, made):
    return {"room inside": p.width - 10}
```

## Entries

- `@taucad/params`: what a model imports.
- `@taucad/params/typescript`, `@taucad/params/openscad`: the readers. KCL's is in `@taucad/zoo` and Python's in `@taucad/python-kernel-core`, each beside its language's own parser.
- `@taucad/params/document`: builds the document from what a reader found.
- `@taucad/params/exponents`: finds the units of numbers without one, from equations over their powers.
- `@taucad/params/facts`: works out a formula's unit, its value, and how far one parameter may go before a rule breaks.
- `@taucad/params/units`: the units and their names.

A target such as `mass: solve(p.wall, made.mass, grams(60, [30, 120]))` is read and checked. Nothing works it out yet.

## License

Apache-2.0
