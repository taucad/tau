# A size in another unit does not creep

The app shows a size in a unit and reads what is typed. Both round once, with `nearest` in `core/src/protocol/units.rs`. A size is a whole number of ticks, a millionth of the unit the model counts in. `Nearest.lean` proves the rounding for numbers of any length, which Kani cannot: dividing by an unknown number is what it is slowest at.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem                                  | In plain words                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------ |
| `nearest_is_nearest`                     | Rounding is off by half a tick at most                                               |
| `only_one_is_nearest`                    | No other whole number is that near                                                   |
| `no_creeping`                            | What is shown, typed back as it stands and shown again, is the same, however often   |
| `own_unit_is_exact` and `whole_is_exact` | A number in the model's own unit, or one that comes out whole, is not changed at all |

## What it assumes

- Numbers on the screen lie more than a tick apart. `most_digits` sees to that.
- That the Rust is the same formula was checked by reading. Kani proves `nearest_is_nearest` on the Rust itself for small numbers, in `core/proofs/src/units.rs`.
