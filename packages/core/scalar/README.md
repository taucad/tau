# @taucad/scalar-core

[![npm](https://img.shields.io/npm/v/@taucad/scalar-core)](https://www.npmjs.com/package/@taucad/scalar-core)
[![license](https://img.shields.io/npm/l/@taucad/scalar-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Parameters as word programs. A kernel traces a model's parameters through its arithmetic, compiles the words it
draws into a static single assignment program over parameter slots, and a host evaluates that program on the CPU
in 64-bit floats at every step of a drag, behind guards, without running the kernel.

## Why @taucad/scalar-core?

- **Exact arithmetic, checked every step.** The evaluator computes every instruction exactly as the JavaScript
  operator or `Math` function it names, in 64-bit floats. Guards are tested at every step with the margins of their
  source; a failed guard, a non-finite value, a structural parameter or a parameter with no slot sends the step to
  the kernel.
- **Only what moved.** `createScalarEvaluator` runs only the instructions that depend on a slot that changed, and
  the program builder shares identical instructions and folds constants, so large programs stay cheap.
- **One planner for every preview.** `planPreview` answers program, anchors or kernel lane for a parametric
  artifact. Slots bind to parameters by JSON pointer and scale, the field program's rule, so a field program's
  uniform slots are a case of it.
- **Kernel-neutral, no dependencies.** No kernel type, no parser, no Node built-in in the payload.

## Install

```bash
npm i @taucad/scalar-core
```

## Quick start

A host plans each preview step from the artifact's slots, program, outputs and guards:

```typescript
import { createScalarProgramBuilder, planPreview, scalarGuardMargins } from '@taucad/scalar-core';

const builder = createScalarProgramBuilder();
const width = builder.slot(0);
const half = builder.emit('div', [width, builder.constant(2)]);
const clearance = builder.emit('sub', [width, builder.constant(10)]);

const subject = {
  slots: [
    {
      name: 'width',
      pointer: '/width',
      scale: 1,
      base: 40,
      level: 'exact',
      reason: 'lifted',
    },
  ],
  program: builder.build(),
  outputs: [{ reg: half }],
  guards: [
    {
      reg: clearance,
      margin: scalarGuardMargins.rule,
      source: 'rule',
      slots: [0],
      name: 'clearance',
    },
  ],
} as const;

const plan = planPreview(subject, { '/width': 50 });
// { lane: 'program', slots: [50], outputs: [25], moved: [0] }
```

A kernel worker traces a build; the bundler rewrites project modules first:

```typescript
import { parseAst } from 'rolldown/parseAst';
import { rewriteScalarSource } from '@taucad/scalar-core/rewrite';
import { createScalarTracer, installScalarRuntime } from '@taucad/scalar-core/tracer';

const code = 'export default (p) => p.width / 2 + 1;';
const {
  code: traced,
  sites,
  gaps,
} = rewriteScalarSource({
  code,
  path: 'main.ts',
  program: parseAst(code),
});

installScalarRuntime();
const tracer = createScalarTracer({ sites });
// Run the rewritten module's main with tracer.parameters(defaults); the kernel's seam calls tracer.resolve
// on every argument and tracer.read on every value read from evaluated geometry.
for (const gap of gaps.filter(({ leaks }) => leaks)) {
  tracer.leak(gap.construct); // code the rewrite could not route: no parameter keeps a live level
}
const report = tracer.report(); // levels' reasons, guards and escapes per parameter
```

**The boundary.** A traced number is an object, so code outside the script that compares it would silently see another
identity (`[30].includes(p.width)`, `new Set([30]).has(p.width)`, `JSON.stringify(p)`). Every call, `new` and tagged
template in rewritten source therefore goes through the runtime. A function of the script receives the scalar; the
kernel library resolves it at its own seam; a built-in or another library receives the plain number, and the parameter
records an escape. Only built-ins that move values without looking at them (`push`, `map`, `Object.entries`, a `Map`'s
values) keep a scalar traced. `nodeOf(value)` reads the expression behind a scalar; a script cannot.

Not covered: a setter or accessor of a library's object the script assigns a scalar to, a library function reached only
through a global set after load, and native code that reads a truth value from an object the script supplies.

## API

| Entry                         | Purpose                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@taucad/scalar-core`         | Instruction set (`scalarOps`), `createScalarProgramBuilder`, `optimizeScalarProgram`, `validateScalarProgram`, `createScalarEvaluator`, guards and margins (`validateScalarGuards`), slots, `planPreview` |
| `@taucad/scalar-core/tracer`  | `Scalar`, the runtime rewritten code calls (`scalarRuntime`, `installScalarRuntime`) and `createScalarTracer` (parameters, `resolve`, `read`, `leak`, `report`, `compile`), `nodeOf`                      |
| `@taucad/scalar-core/rewrite` | `rewriteScalarSource`: ESTree program in, rewritten text and sites out. The bundler supplies the parser (`rolldown/parseAst` or `oxc-parser`)                                                             |

### Instruction set, version 0

`const`, `slot`, `add`, `sub`, `mul`, `div`, `neg`, `sqrt`, `sin`, `cos`, `abs`, `atan2`, `min`, `max`, `sel`,
`floor`, `pow`, `tan`, `asin`, `acos`, `atan`, `mod`, `exp`, `log`. The opcode is the position in this list.
`sel` is `a > 0 ? b : c`; `mod` is JavaScript's `%`. The tracer lowers `hypot`, `cbrt`, `log2`, `log10`, `log1p`,
`expm1` and the hyperbolic functions into these. The list is append-only.

**Reproducibility.** `add`, `sub`, `mul`, `div`, `neg`, `sqrt`, `abs`, `min`, `max`, `floor`, `sel` and `mod` are
fixed by IEEE 754 and give the same bits on every engine. `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `pow`,
`exp` and `log` follow the host's `Math` functions and are **not** bit-reproducible across engines or languages. Do
not depend on bit equality across engines; compare program words with kernel words within a tolerance.

### Program sections

A `ScalarProgram` is `{ ops, args, constants }`: a `Uint8Array` of opcodes (one an instruction), a `Uint32Array` of
every instruction's operands in instruction order, packed by arity, and a `Float64Array` of constants. These are the
parametric artifact container's `programOps`, `programArgs` and `programConstants` sections as they are, read and
written by `@taucad/brep-table-core`; this package has no binary format of its own. `validateScalarProgram` makes the
reader's one check and returns `ScalarIssue`s: `PROGRAM_TOO_LARGE` over `scalarProgramLimits` (262,144 instructions,
1,048,576 constants; `validateScalarGuards` holds the 262,144-guard cap), and `PROGRAM_INVALID` unless every opcode is
known, `args.length` equals the sum of arities, every register operand is earlier and every constant and slot index is
in range.

### Slots

A slot binds one number: the value at its JSON `pointer`, in the parameter's declared unit, times `scale`. A
vector parameter's component has its own pointer (`/size/0`), and `planPreview`'s `changed` is keyed the same way.
`changed` holds every parameter that differs from the base, not only the step's delta: a parameter left out returns
to its base value.
Boolean, integer and text parameters are `structural` in version 0 and have no slot.

### Guard margins, version 0

| Source     | Passes while                  | Least margin |
| ---------- | ----------------------------- | ------------ |
| `rule`     | value > 1e-4 mm               | `1e-4`       |
| `topology` | value > 1e-4 mm               | `1e-4`       |
| `solve`    | `1e-6 - residual` > 0         | `0`          |
| `script`   | value > 0 (fails at equality) | `0`          |

These four are the only sources; a hand-written lift rule's guard is a `rule` guard. A guard passes when its
register is finite and greater than its margin. A producer may write a larger margin, never a smaller one:
`validateScalarGuards` reports a smaller one as `GUARD_INVALID`, and `planPreview` and `failedScalarGuards` test every guard with at
least its source's margin, so a lowered margin never lets a guard pass. A guard's `name` is optional.

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. The instruction set, the twenty reason
codes, the slot and guard shapes, the guard margins and the program sections are wire-visible and were frozen at the
parametric artifact's gate G2 (`tau.parametric/0`); they change only by appending. See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).

## Links

- [Source](https://github.com/taucad/tau/tree/main/packages/core/scalar)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/scalar/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
