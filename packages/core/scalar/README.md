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
- **No step that rounding may have moved.** Beside every register `planPreview` works out how far rounding may have put
  it from the exact value. A step in which an output may be off by more than a millionth of its size goes to the kernel.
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
  names: [], // no register is given, turned or solved
} as const;

const plan = planPreview(subject, { '/width': 50 });
// { lane: 'program', slots: [50], outputs: [25], moved: [0] }
```

How fast a result changes with a slot, at the point where an evaluator stands:

```typescript
import { createScalarEvaluator, pullScalarRates, scalarRates, scalarReach } from '@taucad/scalar-core';

const evaluator = createScalarEvaluator({ program, slots: [40] });
const up = scalarRates(program, evaluator.registers, 0, 'up'); // every register, as slot 0 grows
const weights = new Float64Array(program.ops.length).fill(1);
const all = pullScalarRates(program, evaluator.registers, weights, 1); // one weighted sum, by every slot
const { to, stop } = scalarReach(evaluator, subject.guards, { slot: 0, limit: 100 }); // how far the guards hold
```

`NaN` is "no rate" and spreads: a jump, the edge of a domain, or a corner for `pullScalarRates`, whose two sides `scalarRates` gives. It never reads as 0.

A kernel worker traces a build of a script whose operators, tests and calls go through the runtime:

```typescript
import { createScalarTracer, observeScalarLeaks, scalarRuntime } from '@taucad/scalar-core/tracer';

const tracer = createScalarTracer();
const stop = observeScalarLeaks((detail) => {
  tracer.leak(detail); // out of the trace's sight: no parameter keeps a live level
});
const { width } = tracer.parameters({ width: 40 });
// The kernel's seam calls tracer.resolve on every argument and tracer.read on every value read from evaluated geometry.
const half = tracer.resolve(scalarRuntime.div(width, 2)); // 20
stop();
const report = tracer.report(); // levels' reasons, guards and escapes per parameter
```

The rewrite that makes a script call the runtime belongs to the kernel plugin that traces (`@taucad/replicad`). Observe the
modules' own evaluation as well as the run: what module scope sets up reaches the run.

### What the tracer observes

A level of `exact` or `pose` is a claim of proof, so the tracer has a list of what it observes and a default for the
rest. Anything not listed here makes every parameter `structural`; a construct nobody thought of costs levels, never
correctness.

A traced number stays traced through:

- **Operators and tests** of the script on numbers: arithmetic, comparison, equality, truthiness, `switch`, `typeof`,
  `instanceof`. A test records a guard or a structural reason.
- **`Math`**, `Number`, `Boolean`, `Number.isFinite`, `Number.isNaN`, `Number.isInteger`, `Number.isSafeInteger`,
  `isFinite`, `isNaN` and `Object.is`.
- **Functions, closures and classes of the script**, private members included. A class may extend another of the script,
  `Object`, `Map`, `Set`, `WeakMap`, `Error`, `TypeError` or `RangeError`.
- **Built-ins that only move values**: the array methods that copy, reorder, visit or select by a callback, `Array.from`,
  `Object.entries`, `Object.assign` and their like, `Map`, `Set`, iterators and promises. `carriers` in
  `src/tracer/runtime.ts` is the list, with the arguments each one reads.
- **The kernel library**, which resolves scalars at its own seam and gives the numbers it reads from geometry back as
  scalars. It must not hand a script a plain object that it reads again later.

A test on a value the program would round otherwise than JavaScript does (`Math.hypot`, `Math.cbrt` and the other
functions with no instruction, see below) makes its parameters `structural`: near equality its guard could pass where the
script takes the other branch. Such a value stays traced everywhere else.

A caller that can hold a test better than a guard on it takes the test with `onTest`: the trace then records neither a
guard nor a reason for it, and the levels of its parameters are the caller's to answer for. `@taucad/replicad` does so for
what a finder's callback asks of the middle of an edge. The bound of a loop is never offered.

A parameter alone becomes `structural` (it records an escape) where a value leaves in the open: into any other built-in,
a template literal, a bitwise operator or a computed key. Such code may have primitives and plain data (objects, arrays,
dates, regular expressions, buffers, with data properties only). The number takes the scalar's place in the script's own
object; nothing is copied or wrapped, and a script cannot tell the two apart.

What the kernel library answers other than a number is an answer too: a boolean, text, `null` or `undefined`, a thrown
error, a list, which class an object has, whether two objects are the same. `observeKernelAnswers` reports each one
that a script gets from a function, a constructor, a method or a member, and each member a script assigns; the plugin
that knows the library decides what may change with a parameter and calls `tracer.leak(detail, indices)` with the
parameters behind it. Without an observer these answers are not seen, so a plugin that claims `exact` or `pose` must
install one. `@taucad/replicad` lets every answer escape that is not listed as the same for all parameters: an object
of the library where a member always gives one, or a fixed set of reported numbers. Which parameters are behind an
object, that plugin takes from where the object came from: the values the trace saw it made from. An object a script
came by unseen (a pattern took it out of another one) has an unknown origin, which no later call changes, and every
parameter is behind it.

Every parameter becomes `structural` (a leak) when the trace cannot say what was read: another built-in is given a function,
a class instance, an accessor, a frozen object that holds a scalar, or more than 262,144 objects and properties in one
run; a well-known symbol (`Symbol.toPrimitive`, `Symbol.hasInstance`) or `__proto__` is used; an object is written to one
the script did not make; a class extends another built-in; `Proxy`, `eval` or `Function` is used; an object of the
kernel library is taken apart by a pattern, a spread, `in`, `for … in` or `Object.keys` and its like; or a library other than the kernel's is imported.

Two assumptions remain. A platform function written in JavaScript is known only if it is a global, or a member of one,
when the package loads. And a kernel library that breaks the rule above is not caught here.

## API

| Entry                        | Purpose                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@taucad/scalar-core`        | Instruction set (`scalarOps`), `createScalarProgramBuilder`, `optimizeScalarProgram`, `pruneScalarProgramSteps`, `scalarSlotMaskSteps`, `validateScalarProgram`, `createScalarEvaluator`, guards and margins (`validateScalarGuards`), slots, `planPreview`, rates (`scalarRates`, `pullScalarRates`, `scalarReach`) |
| `@taucad/scalar-core/tracer` | `Scalar`, the runtime rewritten code calls (`scalarRuntime`, `installScalarRuntime`) and `createScalarTracer` (parameters, `resolve`, `read`, `unwrap`, `leak`, `report`, `compile`), `observeScalarLeaks`, `observeKernelAnswers`, `isKernelObject`, `nodeOf`                                                       |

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

### The bound of rounding, version 0

Beside a register `v` stands `e`, and `v` is no farther than `e` from the number that exact arithmetic gives. Each
instruction has one rule: what the bounds of its operands can do to the result, and one rounding. A divisor or a root
that its bound lets come to zero leaves no bound; an angle that may cross the cut of `atan2` may be a whole turn off;
where rounding may change which side `sel` takes, or the whole number of `floor`, the jump is added.

`planPreview` sends a step to the kernel, with the cause `rounding`, where

- an output's `e` is over 1e-6 of its size (of 1, for a smaller one) or over 1e-5,
- a guard of source `rule` or `topology` less its `e` is not above zero, or
- a program has no `names`: its producer said nothing of them.

A producer names the registers whose rule would ask too much (`ScalarName`, one a register at most). A name that is left
out makes a bound larger, never smaller; one that is wrong makes it wrong.

| Name     | The register                                                 | Its bound                                                                               |
| -------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `given`  | a number that the script computed and hands to the kernel    | 0: the kernel gets the same double                                                      |
| `turn`   | an angle less whole turns, held to its branch by a guard     | that of the angle, without the jump at the cut, while the guard holds                   |
| `solved` | a coordinate of a point from a solve that is run to its root | the limit of the residual times the root of the number of equations, over the isolation |

`specs/lean/Bound.lean` proves it by induction over the program, from assumptions that it names: each operation rounds once,
the error and the slopes of the library functions (`bound.test.ts` holds both against more digits, on the engine that runs it),
and no underflow. It says that a formula was worked out well, not that it is the right one.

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
