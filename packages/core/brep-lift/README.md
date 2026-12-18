# @taucad/brep-lift-core

[![npm](https://img.shields.io/npm/v/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![downloads](https://img.shields.io/npm/dm/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/brep-lift-core)](https://www.npmjs.com/package/@taucad/brep-lift-core)
[![license](https://img.shields.io/npm/l/@taucad/brep-lift-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

The lift: it turns a traced build and the kernel's face table at the base point into a word program over parameter
slots. Its outputs are words of that table, its guards say where the table keeps its structure, and each slot gets a
level (`exact`, `first-order` or `structural`) with a reason. It reads topology from the kernel's table and recomputes
numbers; it never predicts topology.

## Why @taucad/brep-lift-core?

- **Exact where it lifts, honest where it does not.** Every rule surface is matched against the kernel's record at the
  base; every output passes the base-point check before it is written. A face no rule matches, a face with a parameter
  map and a kept Bézier trim stay unlifted (`notLifted`), and the parameters that reach them drop to `first-order`.
- **Complete guards by rule family.** Each family declares its guard set (profile sides, offsets, fillet tori, vertex
  roots, trim directions, loop order, finder clauses). A finder clause the rules cannot guard marks its parameters
  `no-guard`; an equality that holds only at the base marks them `structural`.
- **Kernel-neutral.** No kernel import: a kernel plugin maps its operation names to the rule vocabulary
  (`liftRuleNames`) and hands over its trace, its table and its shadows.

## Install

```bash
npm i @taucad/brep-lift-core
```

## Quick start

```typescript
import { compareLiftedWords, lift } from '@taucad/brep-lift-core';

// `table` and `shadows` come from the kernel's face table at the base; `operations`, `slots` and `guards` from the
// traced build; `rules` is the kernel plugin's operation-to-rule map.
const { artifact, demoted } = lift({
  table,
  shadows,
  slots,
  operations,
  guards,
  rules,
});

// In continuous integration only: compare every output with a kernel build at a point that moves every slot.
const check = compareLiftedWords(artifact, movedSlots, movedShadows);
```

## API

| Export                                                                                                      | Purpose                                                                         |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `lift(input)`                                                                                               | The artifact without its table, the demoted slots and statistics                |
| `compareLiftedWords(artifact, slots, shadows)`                                                              | Every output against kernel words, with the guards that fail there              |
| `checkAllParametersMoved(...)`                                                                              | The all-parameters-moved check; returns the pointers to demote (`check-failed`) |
| `demoteSlots(slots, pointers, reason?)`                                                                     | Slots demoted to `first-order` for the life of a structure                      |
| `liftRuleNames`, `liftRuleFamilies`                                                                         | The rule vocabulary and the guard set each family declares                      |
| `liftMatchTolerance`, `liftBaseTolerance`, `liftWordTolerance`, `finderClauseTolerance`, `newtonIterations` | The fixed numbers of version 0                                                  |

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`.
See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/core/brep-lift)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/brep-lift/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
