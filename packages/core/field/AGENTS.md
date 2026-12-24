# @taucad/field-core

## Responsibility

The field artifact contract: envelope, validator, uniform layout, hashes, preview plan and WGSL glue

- Nx project: `field-core`
- Project root: `packages/core/field`
- Placement: `packages/core`
- Package kind: publishable dependency-light core support
- Build mode: tsdown ESM build enabled
- Host target: browser

## Entrypoints

- `src/index.ts`
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint field-core
pnpm nx test field-core --watch=false
pnpm nx typecheck field-core
pnpm nx build field-core
pnpm nx pkgcheck field-core
pnpm nx size field-core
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

- The wire contract is `docs/research/artifacts/wgsl-kernel-gpu-render-output-blueprint/contract-v0.md` (contract v0, third draft). A change to the envelope shape, a hash recipe or a limit changes that contract first.
- The package has no runtime dependencies: SHA-256 and base64 are local so `createFieldRender` stays synchronous on every host. `naga-wasm` is a test-only dependency that validates the module plus the generated glue.
- `src/gpu/` runs on any WebGPU device and reads no host globals except `navigator.gpu`. Its suite runs on Dawn (`webgpu`, test-only) and needs a Vulkan adapter on Linux: CI selects lavapipe with `VK_ICD_FILENAMES`; locally install `mesa-vulkan-drivers`. It fails, not skips, without one.
- `src/webgl2/` is the mesher's WebGL2 half: it takes naga by injection (no runtime dependency) and its suite runs in headless Chromium (`pnpm nx run field-core:verify-browser`, `*.browser.test.ts`), comparing it with the WebGPU sampler on SwiftShader in the same page. The Node suite excludes `*.browser.test.ts`.
- `src/fixtures/` holds the contract's bracket and a textured, clocked module, both after the `m_` prefix.
- `src/testing.ts` (`@taucad/field-core/testing`) holds the cross-renderer fixtures: the R6 thin-shell ear, drawn by the viewer's `field-trace.browser.test.ts` and the image plugin's `field-march.test.ts`.

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

<!-- Browser lane proof run; reverted before merge. -->
