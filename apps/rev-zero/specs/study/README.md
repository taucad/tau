# Kept answers stand in for a solve

`core/src/study/keep.rs` solves each load of a study once, as if it were 1 and the material's stiffness were 1. Everything else is a sum of kept answers. `KeptAnswers.lean` proves that this gives the answer to the study, and how far off the sum can be. `core/proofs/src/study.rs` proves with Kani which changes need a solve.

## Run it

```sh
scripts/specs.sh quick
```

## What holds

| Theorem                          | In plain words                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `one_load`                       | An answer to a load of 1 at a stiffness of 1, times size over stiffness, is the answer to the load as it is                      |
| `two_loads`                      | Answers add up                                                                                                                   |
| `imposed`                        | What a held temperature does is the same in every material                                                                       |
| `study`                          | The three together: what `study_plan` puts in a mix                                                                              |
| `film_keeps_it`                  | With air at the surface no factor turns one material's answer into another's                                                     |
| `cross`                          | Cauchy and Schwarz, for the energy of a part                                                                                     |
| `error_of_scale`, `error_of_sum` | A sum is off by no more than its parts together, each times how often it is taken                                                |
| `good_enough`                    | If the bound is at most `good` times what is left of the sum's size after it, the error is at most `good` times the exact answer |

## What it assumes

- The matrix is symmetric and no movement gives energy from nothing. The engine has to show that for its own.
- The numbers are exact. The app adds in double precision, and `share_off` leaves a billionth for it.
- The solver's own bound on its error is right. That is the check's work, not this file's.
- That the code multiplies and adds as the theorems do was checked by reading, and by `cargo run --example studies`, which compares each sum with an answer solved afresh.
