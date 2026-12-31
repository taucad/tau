# Words that come on the screen

An answer is laid out as it arrives and uncovered along its lines, by `core/src/protocol/pour.rs`. The rules for one picture are proved with Kani for every state (`core/proofs/src/pour.rs`). `Fade.lean` has the two that hold a product of numbers which change, for all sizes.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem         | In plain words                                                                        |
| --------------- | ------------------------------------------------------------------------------------- |
| `stronger`      | While the two edges go on, no word gets weaker again. So nothing flickers             |
| `at_most_whole` | And none is drawn stronger than whole                                                 |
| `evenly`        | A bubble gets higher by at most a quarter of what the front goes, whatever comes next |

## What it assumes

- The edges never go back. Kani proves that of `pour_step` (`words_never_go_back`).
- A line is at least four times as long as what it adds to the height. Kani proves that of `line_length`.
- The system draws the strength that it is given, a gradient between the two edges.
