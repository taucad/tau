# The bill of materials, for a list of any length

The rules of what there is to buy and to make, in Lean. Kani proves the same rules on the Rust in `core/proofs/src/bom_*.rs` at a bound. The decisions are in [bill-of-materials.md](../../docs/decisions/bill-of-materials.md).

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the modules in the order they are built and the axioms their theorems may rest on.

## What holds

| Module  | In plain words                                                                                                                                                                                         | The Rust       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `Say`   | A word said of some pieces holds for exactly these, and a word said of all of a row holds for a later copy (`meant_has_it`, `others_keep_theirs`, `later_copy_has_it`)                                 | `bom_say.rs`   |
| `Lines` | Every piece is on one line, the numbers of all lines make the number of pieces, and nothing is to be made of which nobody said how (`one_line`, `nothing_dropped`, `no_way_is_never_made`)             | `bom_list.rs`  |
| `Stock` | Amounts and packs are enough and not a step too much, a sum does not depend on the order, and what is missing or guessed is told (`packs_enough`, `sum_reordered`, `missing_is_told`, `guess_is_told`) | `bom_stock.rs` |
| `Saw`   | No board is cut beyond its end, no piece is lost, and every board that is cut can be bought (`saw_boards_hold`, `saw_nothing_lost`, `every_board_is_bought`)                                           | `timber.rs`    |
| `Text`  | A name of several texts can be told apart from every other (`names_apart`)                                                                                                                             | `bom_name.rs`  |
| `Table` | A table reads back as it was written, no field begins a formula, and no field breaks a line (`read_written`, `never_a_formula`, `no_control_left`)                                                     | `bom_table.rs` |

## What it assumes

- That the Rust is the same rule was checked by reading. Kani holds the functions in `bom_*.rs` to the same statements at its bounds, one piece, one sum or one row at a time.
- Counting the pieces into lines (`nothing_dropped`) is the walk of `part_bom.rs`, which has a proof of its own, and then the grouping in `core/src/bom/mod.rs`, which has none. Going through all pieces of wood (`saw_*`) is a loop in `core/src/wood.rs` around the steps of `timber.rs` that Kani has. The example `bill` holds both to a small project.
- Looking up names, renaming, merging two files and writing words for the person are in `core/src/bom` and `core/src/git/merge.rs`. They are tried by the same example and not proved.
- Numbers are whole and have no largest one. That no sum or product in the Rust goes over its type is proved there.
- What a piece measures, and how it is made, is given.
