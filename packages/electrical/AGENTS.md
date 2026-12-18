# @taucad/electrical

## Responsibility

Kernel-neutral electrical metadata contract: the TAU_electrical document, its admission, validation and canonical serialization

- Nx project: `electrical`
- Project root: `packages/electrical`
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
pnpm nx lint electrical
pnpm nx test electrical --watch=false
pnpm nx typecheck electrical
pnpm nx build electrical
pnpm nx pkgcheck electrical
pnpm nx size electrical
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

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

- The package is `"private": true` until the npm name `@taucad/electrical` is reserved (`bootstrap-package`). `nx release publish` skips it and `scripts/src/check-release-projects.ts` admits it to the release train, so it keeps the group's version. Until `private` is dropped, no publishable package may depend on it (the same script fails when a publishable's `dependencies`, `peerDependencies` or `optionalDependencies` name a private workspace package): `@taucad/geometry-core` carries the payload bytes without parsing them, `@taucad/viewer` bundles it from a `devDependencies` entry (`isBundleablePrivateProject` in `tools/nx`), and the manifest's `electrical?` field in `libs/types` is a structural stand-in (`GeometryComponentElectrical`). Dropping `private` stops the bundling: move the viewer's entry to `dependencies` and make the manifest field `TauElectricalPayload`.
- The canonical bytes (`serializeElectrical`) are the wire contract of both carriers: the GLB `TAU_electrical` bufferView and the SVG metadata block. Any change to key order, escaping or number formatting is a breaking change.
- Issue codes in `ElectricalIssueCode` are stable wire values; add codes, never rename them within `schemaVersion` 1.
- An enum value a reader does not know degrades to `unknown` with an `UNKNOWN_VALUE` warning (layer kind, component side, marker severity, pad shape type); only a value of the wrong JSON type fails the document. A pad of shape `unknown` has no copper: `createElectricalHitIndex` skips it.
