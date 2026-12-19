# @taucad/solidcraft

## Responsibility

SolidCraft Code (TSX) authoring library for Tau's beta SolidCraft kernel. The kernel is `solidcraftKernel` in `@taucad/replicad` (`packages/plugins/replicad/src/solidcraft.kernel.ts`); keep it there so OpenCascade stays in Replicad's kernel pack.

- Nx project: `solidcraft`
- Project root: `packages/plugins/solidcraft`
- Placement: `packages/plugins`
- Capabilities: none (dialect consumed by `@taucad/replicad`)
- Host target: `browser`
- Build mode: tsdown ESM build enabled

## Entrypoints

- `src/index.ts`
- `src/solidcraft.dialect.ts`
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

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.
