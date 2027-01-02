# @taucad/scalar-core

## Responsibility

Traced scalars, the word-program instruction set, the 64-bit evaluator, guards, slots and preview planning

- Nx project: `scalar-core`
- Project root: `packages/core/scalar`
- Placement: `packages/core`
- Package kind: publishable dependency-light core support
- Build mode: tsdown ESM build enabled
- Host target: browser

## Entrypoints

- `src/index.ts` (`.`: instruction set, program builder and optimizer, evaluator, guards, slots, `planPreview`)
- `src/tracer/index.ts` (`./tracer`: scalar runtime and tracer)
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint scalar-core
pnpm nx test scalar-core --watch=false
pnpm nx typecheck scalar-core
pnpm nx build scalar-core
pnpm nx pkgcheck scalar-core
pnpm nx size scalar-core
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../../AGENTS.md)
- [packages AGENTS](../../AGENTS.md)

Then follow the [AGENTS policy](../../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Core workflow](../../../.agents/skills/create-core/SKILL.md)
- [Learning maintenance](../../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../../docs/policy/workspace-project-policy.md)
- [Library API policy](../../../docs/policy/library-api-policy.md)
- [Testing policy](../../../docs/policy/testing-policy.md)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

- Charter: `docs/research/brep-wgsl-field-rendering-blueprint.md` (W25, D16, D30, I10). Kernel-neutral (I5): no kernel import.
- The instruction set (`scalarOps`, opcode = position), the twenty reason codes, the slot and guard shapes and the guard margins are wire-visible and frozen at gate G2 (`contract/parametric-v0.md` in the charter's artifacts). Append only; never reorder.
- `ScalarProgram`'s `ops`/`args`/`constants` are the container's `programOps`/`programArgs`/`programConstants` sections. Do not add a binary format here (G2 ruling 6 removed `TSP0`); the container belongs to `@taucad/brep-table-core`.
- Slots carry no `component` or `domain` (G2 ruling 8). Guard sources are `script`, `rule`, `topology`, `solve`; evaluation never tests a guard below its source's margin.
- The evaluator must equal JavaScript's own operators bit for bit; `evaluate.test.ts` and `tracer/tracer.test.ts` hold that with property tests.
- `src/tracer/boundary.ts` and `runtime.ts` are the boundary between traced code and everything else, and their default is a leak (every parameter structural). README, "What the tracer observes", states the subset; change both together. Never copy or wrap a script's object to look inside it. The kernel library's answers go to `observeKernelAnswers`; never add a member to a library prototype, which the library checks.
- A built-in keeps a scalar traced only through `carriers`, one entry read in the specification at a time. No regular expression in either file: it would change `RegExp.$1`.
- The rewrite that calls the runtime is in `@taucad/replicad` (`packages/plugins/replicad/src/tracer/rewrite/`), with the tests that hold the two together: `boundary.test.ts`, `differential.test.ts`, `soundness.test.ts` and `examples.test.ts`. Run them after any change here; `SCALAR_SOUNDNESS=1` tries every combination.
- `plan.test.ts` holds `planFieldPreview` (dev dependency `@taucad/field-core`) equal to an adapter over `planPreview`; field-core itself is not changed from here.
- `NaN`: no rate, never 0. Change `specs/lean/Rates.lean` with `rates.ts`.
- Change `specs/lean/Bound.lean` with `bound.ts`, a mutant for each rule. A new instruction needs a rule there, in the oracle and in `bound.test.ts`; without one a bound may be too small.

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.
