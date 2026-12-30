# Looking at parts instead of joining them

A check asks which bodies of a model touch and which are in the same place. `core/src/contact` answers from triangles without joining anything. It skips what is far, compares each pair of shapes once, and keeps what it found. `Contact.lean` proves that none of that changes an answer.

| Theorem                  | In plain words                                                                                                   | In the code                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `strays_bound`           | The distance between two surfaces differs from that between their triangles by no more than both strays          | what `protocol/contact.rs` takes for granted  |
| `walk_misses_nothing`    | A pair of triangles that is near is looked at, whichever box is opened first                                     | `walk` in `contact/mod.rs`                    |
| `walk_stays_inside`      | Every pair that is looked at has one triangle of each body                                                       | the same                                      |
| `sweep_misses_no_pair`   | Two bodies that come within reach of each other on the long axis are paired                                      | `beside` in `contact/mod.rs`                  |
| `one_root_is_one_body`   | Two bodies are counted as one exactly when a chain of touching bodies leads from one to the other                | `Groups` in `contact/mod.rs`                  |
| `kept_is_fresh`          | An answer from memory is the one that a fresh look would give                                                    | `Contacts`, and the kept steps of `replicad/` |
| `forgetting_is_harmless` | Whatever is let go of, what stays is true. The room there is changes how long a check takes, never what it finds | `trim`, and `Memory::forget` in `bind.hpp`    |

The rules on whole numbers are proved with Kani on the shipped source: `core/proofs/src/contact.rs`, and `engines_that_share_stay_within_their_rooms` in `memory.rs`.

## What is not proved

- That the code is the algorithm in the file was checked by reading, and by comparing the answers with those of the old check, which joined all parts, over the examples of the app.
- The distance between two triangles, and the boxes, are worked out in floating point. A box counts as a ten-thousandth of a micrometre nearer than it is, for what rounding did.
- That a triangle strays no further from its surface than was asked for is OpenCascade's word.
- A name is a hash of all that an answer depends on. That no two names are the same by chance is assumed: they have 128 bits.

## Run it

```sh
scripts/specs.sh quick
```
