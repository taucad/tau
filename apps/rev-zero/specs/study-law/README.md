# A law of one's own gives no energy from nothing

A study can say for itself what a material does: a small matrix that turns a slope into what flows, or a strain into a stress. `core/src/study/law.rs` looks at it with exact fractions before anything is solved. It takes out the last row and column, wants the number in their corner to be above 0, and goes on with what is left. `OwnLaw.lean` proves that a matrix it lets through is sound.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem | In plain words                                                                            |
| ------- | ----------------------------------------------------------------------------------------- |
| `split` | Taking out a row and column leaves a square, times the corner, and the energy of the rest |
| `sound` | When every corner was above 0, no slope gives energy                                      |
| `costs` | Then only a slope of 0 costs none, so a part that is held has one answer                  |
| `added` | The same for a cube, which adds up points, and for a part, which adds up cubes            |

## What it assumes

- The numbers are exact. In `law.rs` they are: every number of a study is a fraction of whole numbers, and no step rounds it.
- The engine rounds. So `law.rs` asks for a millionth of the diagonal where the proof needs more than 0.
- That `law.rs` does the steps of `left` was checked by reading, and by `cargo run --example studies`, which tries laws that are sound and laws that are not.
