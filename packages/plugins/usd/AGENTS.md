# @taucad/usd

## Responsibility

USD assembly kernel for @taucad/runtime: composes USDA stages whose parts are files of any other kernel

- Nx project: `usd`
- Project root: `packages/plugins/usd`
- Placement: `packages/plugins`
- Capabilities: `kernel`
- Host target: `browser`
- Build mode: tsdown ESM build enabled

## Entrypoints

- `src/index.ts`
- `src/usd.plugin.ts`
- `src/usd.kernel.ts`
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint usd
pnpm nx test usd --watch=false
pnpm nx typecheck usd
pnpm nx build usd
pnpm nx pkgcheck usd
pnpm nx size usd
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

- Parts are built through `KernelServices.models`; this package has no geometry engine. Keep it free of any other kernel's name: a new kernel works as a part without a change here.
- `composition.ts` and `joint-rules.ts` hold decisions only and have Lean models in `specs/lean`; `pnpm nx run usd:formal:lean` checks them. Change the model with the rule, then `node tools/formal/src/cli.ts update packages/plugins/usd`.
- A part's mesh is asked for with `immediate` storage. The assembly itself is never stored, because it takes no time to put together.
- `agent/doctrine.md` holds an example that `usd.kernel.test.ts` builds. Keep it within the system-skill budget.
