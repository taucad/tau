# @taucad/brep-table-core

## Responsibility

Kernel-neutral BRep face table: reader, writer, validator, structure signature and CPU reference intersector

- Nx project: `brep-table-core`
- Project root: `packages/core/brep-table`
- Placement: `packages/core`
- Package kind: publishable dependency-light core support
- Build mode: tsdown ESM build enabled
- Host target: browser

## Entrypoints

- `src/index.ts`
- `src/validated/index.ts` (`./validated`: opens a table without validating it; the viewer's BRep table loader only)
- `src/rates/index.ts` (`./rates`: `massRates`, how volume, mass and balance change with each parameter)
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint brep-table-core
pnpm nx test brep-table-core --watch=false
pnpm nx typecheck brep-table-core
pnpm nx build brep-table-core
pnpm nx pkgcheck brep-table-core
pnpm nx size brep-table-core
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

- One dependency, `@taucad/scalar-core`, and no kernel or GPU type (rule V12, invariant I5): `src/boundary.test.ts` fails on any other non-`#` import in library source, any other manifest dependency, or a kernel or GPU type name.
- Issue codes are append-only, and `src/fixtures/corpus` holds one negative table for each `TABLE_` code. `src/corpus.test.ts` fails when a code has no fixture. After a deliberate layout change, regenerate the corpus with `WRITE_FIXTURES=1 pnpm nx test brep-table-core --watch=false` and review the manifest diff; never hand-edit the `.tft1.gz` files.
- `src/fixtures/artifact` holds the `TPA0` artifact corpus: one negative for each code the artifact validator adds (`src/artifact.test.ts` fails when one has none); regenerate it with the same `WRITE_FIXTURES=1` run.
- `src/fixtures/signature` holds the structure-signature test vectors (preimage and digest). A change to either is a format change, not a test update.
- `src/fixtures/tables` and `src/fixtures/rays` hold two re-encoded bench tables and 64 stored OpenCascade section-query hits each; the intersector must agree within 0.01 mm. The full fixture set is outside this repository: `BREP_TABLE_FIXTURES=<dir> pnpm nx test brep-table-core --watch=false` runs `src/brain-fixtures.test.ts` over every `<id>.tft1.gz` there (and `rays/<id>.rays.json` when present).
- Derived boxes are never inputs: the writer computes them, and a host calls `recomputeDerived` after writing a face's words. `applyOutputs` does both for a drag step; `header.bounds` keeps the base's bounds.
- `compareOutputs` compares faces in list order first, and as a set (`src/match-faces.ts`) where that order finds a difference, by a key that few faces, or few holes of one face, share. Keep that work near linear: `src/match-faces.test.ts` counts it. `src/relisted.test-support.ts` lists a table another way: use it for any new test of the comparison.
- `src/drawn-check.ts` runs at every drag step, 0.5 ms at most for a part of 250 faces, a plate with 240 holes too, whichever way they are in a row: count its work, never time it, and sort along the direction in which boxes overlap least before you compare all with all. Change `specs/lean/drawn/DrawnTable.lean` with it, then run `node tools/formal/src/cli.ts update packages/core/brep-table`; `mutants.json` beside it quotes its lines.
- `src/anchor-rules.ts` holds what `combineAnchors` decides, proved in `specs/lean/Anchors.lean`: change the two together, regenerate with `FORMAL_UPDATE=1` and `node tools/formal/src/cli.ts update packages/core/brep-table`, and keep `specs/lean/mutants.json` caught.
