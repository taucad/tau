# @taucad/brep-lift-core

## Responsibility

Lift rules that turn a traced build and its kernel face table into a word program with outputs, guards and slot levels

- Nx project: `brep-lift-core`
- Project root: `packages/core/brep-lift`
- Placement: `packages/core`
- Package kind: publishable dependency-light core support
- Build mode: tsdown ESM build enabled
- Host target: browser

## Entrypoints

- `src/index.ts`
- `src/rules/index.ts` (`/rules`: the rule families, passed to `lift` as `interpreter`; the root imports only their types)
- `src/check/index.ts` (`/check`)
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint brep-lift-core
pnpm nx test brep-lift-core --watch=false
pnpm nx typecheck brep-lift-core
pnpm nx build brep-lift-core
pnpm nx pkgcheck brep-lift-core
pnpm nx size brep-lift-core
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

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

- Tests run no kernel (I5). `src/fixtures/<model>.json.gz` hold native-extractor tables (base parts and sparse sample
  deltas, with bisected kernel breaks for `drinking-glass`) written offline with the fork kernel; `trace-<model>.json`
  are X4's stored traces. `src/fixtures.test-support.ts` loads both. Regenerate the tables only with the same kernel
  build and extractor version, and keep each file small. `six-axis-arm` keeps three same-structure samples with only
  their `surfaces` and `curves` deltas (the vertex test's inputs); the loader keeps the base's words for a section a
  sample leaves out.
- `specs/lean` holds the proofs of `src/owner.ts`, `src/room.ts` and `src/credit.ts`, and of `crossings`, the
  divisors and the two guards of `newton` in `src/solve.ts`. After a change to one, change its model, write the traces with
  `FORMAL_UPDATE=1 pnpm vitest run src/owner.differential.test.ts src/room.differential.test.ts src/root.differential.test.ts src/line.differential.test.ts src/held.differential.test.ts`
  here, then run `node tools/formal/src/cli.ts update packages/core/brep-lift` and `… mutants …` from the root.
- `src/fixtures/check` holds small real-kernel builds for the host check (an asymmetric L-bracket and two posed parts):
  a `TPA0` artifact and fresh `TFT1` tables at other values, listed in `manifest.json`. `src/drag.test.ts` runs the same
  comparison over a larger set outside this repository with `TAU_LIFT_BUILDS=<dir>`, and prints step and check times
  with `TAU_LIFT_TIMES=1`.
- The record-by-record comparison is `compareOutputs` in `@taucad/brep-table-core`, which owns the record layout; this
  package owns the tolerances, the plan, the causes and the mask.
