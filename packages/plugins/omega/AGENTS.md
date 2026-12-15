# @taucad/omega

## Responsibility

Omega Core GSL implicit-field kernel for Tau

- Nx project: `omega`
- Project root: `packages/plugins/omega`
- Placement: `packages/plugins`
- Capabilities: `kernel`
- Host target: `native`
- Build mode: tsdown ESM build enabled

## Entrypoints

- `src/index.ts`
- `src/omega.plugin.ts`
- `src/omega.kernel.ts`
- `src/native.ts`
- `src/omega.schemas.ts`
- `tau-plugin.json`
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint omega
pnpm nx test omega --watch=false
pnpm nx typecheck omega
pnpm nx build omega
pnpm nx pkgcheck omega
pnpm nx size omega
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

- The worker is Go source in `go/cmd/tau-omega-worker`, built by `scripts/prepare-omega-worker.mts` from the Omega Core commit `omega-source.pin.json` names. Change the pin, `go/go.mod` and `go/go.sum` together; the script refuses a mismatch.
- `tau-plugin.json`, `tau-plugin.variants.json` and `tau-plugin.cdx.json` are composed from layer records (`--compose`); `tau-plugin.golden.json` is recorded with `TAU_OMEGA_RECORD_GOLDEN=1` on the closure suite. A worker source change moves all four.
- Layers are published only by `.github/workflows/omega-layer-publish.yml` from `main`; a bot pin pull request cannot record `tau-plugin.golden.json`, so a change that moves the archive bytes records it in the same pull request.
- Wire names follow the workspace's time policy: milliseconds carry no unit suffix (`timings.read`, `budget`).
- The native suites need the layer (`omega:prepare-layer`) and a host where the native sandbox starts: bubblewrap, socat and ripgrep on Linux, and not uid 0.
- The sandbox and lifecycle suites drive the probe worker (`-tags omega_probe`), because GSL cannot open a file or a socket by itself.
- Host wiring is not done: no catalog row, no host runtime lists `omega()`. When it is added, the UI and runtime-e2e rosters omit it with: `native: the GSL compiler runs as a sandboxed native process; the desktop runtime lists omega()`.
- Record: `docs/research/omega-core-kernel-post-implementation-blueprint.md`.
