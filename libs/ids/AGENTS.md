# @taucad/ids

## Responsibility

Branded id kinds: the `Id` and `IdSchema` types, `idSchema`, the id formats, the prefix table and the mints. A leaf: it depends on `zod` (peer) and `nanoid`, and on nothing from Tau.

- Nx project: `ids`
- Project root: `libs/ids`
- Placement: `libs`
- Build mode: tsdown ESM build enabled
- React mode: disabled with Node test environment
- Tags: `scope:shared, type:lib`

## Entrypoints

- `src/index.ts` (`@taucad/ids`): `id-schema.ts`, `id-formats.ts`, `id-prefix.ts`, `id-mint.ts`, `prefixed-id-body.ts`, `stored-read.ts`
- `src/testing.ts` (`@taucad/ids/testing`)
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint ids
pnpm nx test ids --watch=false
pnpm nx typecheck ids
pnpm nx build ids
pnpm nx size ids
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../AGENTS.md)
- [libs AGENTS](../AGENTS.md)

Then follow the [AGENTS policy](../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Package workflow](../../.agents/skills/create-package/SKILL.md)
- [Learning maintenance](../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../docs/policy/workspace-project-policy.md)
- [Testing policy](../../docs/policy/testing-policy.md)
- [TypeScript policy § 14](../../docs/policy/typescript-policy.md) (branded ids)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

- `idSchema` is the only `.brand()` call in the workspace; `tau-lint/id-declaration` exempts `libs/ids/src/**` alone.
- A prefix enters `idPrefix` only with a mint, and never shares a value: `IdPrefix` fails to compile on a shared prefix, and `scripts:check-id-kinds` checks it too.
- `declarations.test.ts` compiles a consumer of the emitted declarations against `zod@4.1.0` (`zod-floor`), the published peer floor.
