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
  source; a failed guard, a non-finite value or a structural parameter sends the step to the kernel.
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
const { code: traced, sites } = rewriteScalarSource({
  code,
  path: 'main.ts',
  program: parseAst(code),
});

installScalarRuntime();
const tracer = createScalarTracer({ sites });
// Run the rewritten module's main with tracer.parameters(defaults); the kernel's seam calls tracer.resolve
// on every argument and tracer.read on every value read from evaluated geometry.
const report = tracer.report(); // levels' reasons, guards and escapes per parameter
```

## API

| Entry                         | Purpose                                                                                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@taucad/scalar-core`         | Instruction set (`scalarOps`), `createScalarProgramBuilder`, `optimizeScalarProgram`, `validateScalarProgram`, `createScalarEvaluator`, guards and margins, slots, `planPreview` |
| `@taucad/scalar-core/tracer`  | `Scalar`, the runtime rewritten code calls (`scalarRuntime`, `installScalarRuntime`) and `createScalarTracer` (parameters, `resolve`, `read`, `report`, `compile`)               |
| `@taucad/scalar-core/rewrite` | `rewriteScalarSource`: ESTree program in, rewritten text and sites out. The bundler supplies the parser (`rolldown/parseAst` or `oxc-parser`)                                    |
| `@taucad/scalar-core/binary`  | **Provisional.** `encodeScalarProgram` and `decodeScalarProgram`. The layout may change until gate G2 freezes it                                                                 |

### Instruction set, version 0

`const`, `slot`, `add`, `sub`, `mul`, `div`, `neg`, `sqrt`, `sin`, `cos`, `abs`, `atan2`, `min`, `max`, `sel`,
`floor`, `pow`, `tan`, `asin`, `acos`, `atan`, `mod`, `exp`, `log`. The opcode is the position in this list.
`sel` is `a > 0 ? b : c`; `mod` is JavaScript's `%`. The tracer lowers `hypot`, `cbrt`, `log2`, `log10`, `log1p`,
`expm1` and the hyperbolic functions into these.

### Guard margins, version 0

| Source     | Passes while                  | Margin |
| ---------- | ----------------------------- | ------ |
| `rule`     | value > 1e-4 mm               | `1e-4` |
| `topology` | value > 1e-4 mm               | `1e-4` |
| `solve`    | `1e-6 - residual` > 0         | `0`    |
| `script`   | value > 0 (fails at equality) | `0`    |

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. The instruction set, the reason codes, the
guard margins and the binary form are wire-visible and are frozen at the parametric artifact's gate G2; until then
they may change. See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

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
