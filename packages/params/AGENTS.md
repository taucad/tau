# @taucad/params

## Responsibility

Write what the numbers of a CAD model are: units, ranges, rules and targets

- Nx project: `params`
- Project root: `packages/params`
- Placement: `packages`
- Build mode: tsdown ESM build enabled
- React mode: disabled with Node test environment
- Tags: `scope:shared, type:package`

## Entrypoints

- `src/quantities.ts`: what a model imports, through `src/index.ts`
- `src/{typescript,openscad}.ts`: the readers; `src/document.ts`: the one document
- `src/{facts,units}.ts`: formulas and units
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint params
pnpm nx test params --watch=false
pnpm nx typecheck params
pnpm nx build params
pnpm nx pkgcheck params
pnpm nx size params
node tools/formal/src/cli.ts check --tier lean packages/params
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../AGENTS.md)
- [packages AGENTS](../AGENTS.md)

Then follow the [AGENTS policy](../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Package workflow](../../.agents/skills/create-package/SKILL.md)
- [Learning maintenance](../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../docs/policy/workspace-project-policy.md)
- [Testing policy](../../docs/policy/testing-policy.md)
- [Library API policy](../../docs/policy/library-api-policy.md)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

- The authoring form and the six `x-tau-` words are fixed in Tau Brain's `differentiable-provable-kernels-charter` (G13, G18). Change them there first: models in the world and Rev0 use them.
- `src/facts.ts` is tied to `specs/lean/Params.lean`. Change both, then `FORMAL_UPDATE=1` on `facts.differential.test.ts`, then the oracle for the new golden (`docs/policy/formal-verification-policy.md`).
- `specs/documents/` holds one tray in every language with the one document it gives, and one file for each mistake a person makes with the one message it gets. KCL's tray is in `packages/plugins/zoo/specs/`, Python's and its mistakes in `packages/core/python-kernel/python/tests/documents/`. A reader that changes the document changes all of them.
- A reader never runs a model and never throws on one. What is wrong is a problem with its line, and the rest of the document stays usable.
- Kernel-neutral: no import from `@taucad/runtime` or `@taucad/parameters`; both import this package.

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.
