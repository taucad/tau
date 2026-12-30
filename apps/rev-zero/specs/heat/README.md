# How warm a part gets, and how far off an answer can be

`core/src/heat/` works out temperatures on a grid of cubes. `Warm.lean` and `Weaker.lean` prove what is true of the equations it solves, whoever solves them. `core/proofs/src/heat.rs` proves with Kani the two comparisons that decide when to stop.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem                                        | In plain words                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `cube_passes_on`, `cube_rests`, `cube_mirrors` | One cube never passes heat the wrong way, passes none when all of it is equally warm, and is the same seen from both ends             |
| `Part.with`                                    | So does any number of cubes together, however full each one is                                                                        |
| `Part.warmest_gives`, `Part.nothing_lost`      | Nothing flows into the warmest place, and what leaves one node arrives at others                                                      |
| `Part.Step.never_warmer`                       | However long a step in time is, nothing gets warmer than the warmest of what it was and what touches it                               |
| `Part.Step.nothing_lost`                       | What the part stores in a step is what was put in less what the air took                                                              |
| `Part.off`, `Part.made_up`                     | The bound: temperatures that give off at least what an answer owes are at least as far from zero as the answer is off                 |
| `Part.both_most`, `Part.off_weaker`            | The same bound for a material that conducts better one way than another, from a part whose material conducts alike and nowhere better |
| `mean_weaker`                                  | A law that conducts nowhere worse than another one makes a cube that does so too                                                      |
| `Part.Step.errors_add`                         | Errors of steps in time add up and never grow                                                                                         |
| `Melts.back`                                   | The heat that belongs to a temperature gives that temperature back                                                                    |
| `Seen.nothing_lost`, `Seen.rest`               | What one surface radiates to another arrives there, and things that are equally warm exchange nothing                                 |

## What it assumes

- The numbers are exact. The code works in double precision and adds more than it can lose by that, `ROUNDING` in `bound.rs`.
- `Warm.lean` is about a part that conducts alike in all directions, and `Weaker.lean` about any other one at rest. Over time the code gives no bound for the second kind.
- That a part of the weaker kind comes to rest is assumed (`rests`, `spikes`). It does when a film takes heat away, and the code gives no bound without one.
- That a law conducts nowhere worse is decided with exact fractions in `core/src/study/law.rs`, by the steps that `specs/study-law` proves right.
- That the code builds the matrix of `cube` was checked by reading, and by `cargo run --release --example heat`, which spoils an answer on purpose and compares the bound with the true error.
- It says nothing of how near the grid is to the truth.
