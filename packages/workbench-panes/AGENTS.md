# @taucad/workbench-panes

## Responsibility

Tau workbench panes (parameters, model, motion, export, share) shared by the Tau app and the agent plugin viewer

- Nx project: `workbench-panes`
- Project root: `packages/workbench-panes`
- Placement: `packages`
- Build mode: tsdown ESM build enabled
- React mode: disabled with Node test environment
- Tags: `scope:shared, type:package`

## Entrypoints

- `src/index.ts`
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint workbench-panes
pnpm nx test workbench-panes --watch=false
pnpm nx typecheck workbench-panes
pnpm nx build workbench-panes
pnpm nx pkgcheck workbench-panes
pnpm nx size workbench-panes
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
- [Parameter presentation policy](../../docs/policy/parameter-presentation-policy.md) for `src/parameters/**` and the viewer's value pill

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

- `pnpm nx run workbench-panes:validate-shell-parity` (`scripts/src/check-viewer-shell-parity.ts`, in the `scripts:validate` fan-in) fails when a viewer host stops importing `ViewerStage`, `useViewerPartMenu`, `ViewerHeaderActions`, `WorkbenchTab` or `PaneLane`, or carries a copy of them; move its file list with a host file.
