# What a part takes, and what a project makes of it

The rules of the parts warehouse for parts, projects and libraries of any size, in Lean. Kani proves the same rules on the Rust in `core/proofs/src/part_*.rs`, at a bound. Most of that Rust is still to be written, so these are the statements it will be held to. How two devices change one project is in [`../warehouse`](../warehouse/README.md), the decisions in [warehouse.md](../../docs/decisions/warehouse.md).

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the modules in the order they are built and the axioms their theorems may rest on. The modules are worked out elsewhere and taken over with `scripts/warehouse_specs.py <folder>`, so change them there.

## What holds

| Module      | In plain words                                                                                                                                                                                                    | The Rust                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `Warehouse` | What is wrong with the values a part is given is named exactly, whatever their order, and what is accepted fits (`check_names_exactly`)                                                                           | `part_datasheet.rs`           |
| `Datasheet` | The same where one choice changes what another value may be, for every combination of choices, and a choice is never overruled by a typed label (`checkPrim_accepts_iff`, `admit_iff`, `label_against_selection`) | `part_datasheet.rs`           |
| `Nested`    | The same where a choice exists only for some of another (`checkNested_accepts_iff`)                                                                                                                               | `part_datasheet.rs`           |
| `Compose`   | A part from a library is what its author made it, but for the few things a project may say (`sealed_means_alone`, `sealed_refers_once`)                                                                           | `part_seal.rs`                |
| `Pins`      | A pin depends on the files and on nothing else, a build takes only what the pin says, and it never reaches outside the project (`listing_tells_files`, `resolveStored_sound`, `closed_whole_reaches_inside`)      | `part_pin.rs`, `part_lock.rs` |
| `Bom`       | The list of parts has the number that the project needs, one line for equal parts, and not what is inside a bought one (`bom_counts`, `bom_one_line`)                                                             | `part_bom.rs`                 |
| `Json`      | The choices and values of a placed part go from JSON to USD and back, and the other way, without loss (`json_usd_json`, `usd_json_usd`)                                                                           | `part_json.rs`                |
| `Weight`    | A weight that is given wins and counts once, and an unknown one never counts as nothing (`given_wins`, `given_counts_once`, `known_total_known_parts`)                                                            | `weight.rs`                   |
| `Lookup`    | A search gives the best, no more than asked for, in the same order each time (`find_best`, `find_reordered`)                                                                                                      | `part_search.rs`              |
| `Library`   | A device builds the first model it reads, and a new language takes nothing away (`choose_ok_iff`, `choose_gained_language`)                                                                                       | `part_model.rs`               |
| `Hundred`   | The list of the first hundred parts has no part twice, holds all that its parts need, and gives every size an end (`hundred_needs_held`)                                                                          | None: it is about the list    |

## What it assumes

- Two listings never share a hash. `resolve_is_what_was_pinned` names it, and it cannot be proved.
- USD composes a stage as a list of opinions for each field, strongest first. Whether an opinion stands at the place where the project brings the part in is given to `Compose` and not worked out there.
- A part of the person's own, the number of a library and what the scene uses are not in Lean. They are in the model of two devices.
- Numbers are whole numbers of a smallest unit, as sizes are in the app.
- That the Rust is the same rule was checked by reading, where there is Rust.

`Hundred.lean` is written by a program from `first-100.json`, the list that the parts were planned with. Its first lines name files that are not in this repository. Both describe the plan and not the library: sizes and grades were corrected when the parts were written. What holds for the parts that are there is checked when each is admitted (`scripts/warehouse-check.sh`).
