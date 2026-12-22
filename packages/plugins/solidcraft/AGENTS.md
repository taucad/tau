# @taucad/solidcraft

## Responsibility

SolidCraft Code (TSX) kernel plugin for Tau (beta)

- Nx project: `solidcraft`
- Project root: `packages/plugins/solidcraft`
- Placement: `packages/plugins`
- Capabilities: `kernel`
- Host target: `browser`
- Build mode: tsdown ESM build enabled

## Entrypoints

- `src/index.ts`
- `src/solidcraft.plugin.ts`
- `src/solidcraft.kernel.ts`
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint solidcraft
pnpm nx test solidcraft --watch=false
pnpm nx typecheck solidcraft
pnpm nx build solidcraft
pnpm nx pkgcheck solidcraft
pnpm nx size solidcraft
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../../AGENTS.md)
- [packages AGENTS](../../AGENTS.md)
- [packages/plugins AGENTS](../AGENTS.md)

Then follow the [AGENTS policy](../../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Plugin workflow](../../../.agents/skills/create-plugin/SKILL.md)
- [Create Kernel workflow](../../../.agents/skills/create-kernel/SKILL.md)
- [Learning maintenance](../../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../../docs/policy/workspace-project-policy.md)
- [Runtime architecture policy](../../../docs/policy/runtime-architecture-policy.md)
- [Library API policy](../../../docs/policy/library-api-policy.md)
- [Testing policy](../../../docs/policy/testing-policy.md)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

- The engine and upstream's TypeScript client come from `@taucad/solidcraft-wasm`, built and published by [`taucad/solidcraft-wasm`](https://github.com/taucad/solidcraft-wasm). Change the engine, its patches or the upstream pin there, publish, then raise the catalog version here. Tau builds no part of it.
- That build holds every command upstream's client can send and every file format. It leaves out only what serves SolidCraft's own window. `engine.commands` lists what it holds.
- A design handle is the list of engine commands that builds it, so a snapshot is plain data and any engine instance can rebuild it.
