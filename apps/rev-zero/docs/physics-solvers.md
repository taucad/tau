# What each solver takes

Made by `cargo run --features physics --example physics -- solvers`. Do not edit it. The check of the examples fails when it is not what the program has.

A model is handed to a solver whole or not at all, and what is not taken is named (`core/src/laws/takes.rs`, proved in `specs/physics/Solver.lean` and by Kani). A part in no row has no word in that solver. One in a row still has to stand with others as the solver's own things do, and the writer refuses it by name where it does not.

## MuJoCo

| Law                      | On what                                                                                                                                                          | Its numbers                                | Also                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------ |
| `carries`                | a place of a point, a value of a field                                                                                                                           |                                            | several at once                |
| `responds`, by lines     | a number that the model keeps, a way of a frame in another, a length along a path, a slope of a field                                                            | steady                                     | sums                           |
| `responds`, by lines     | a number that the model keeps                                                                                                                                    | steady, from a person, read from the model |                                |
| `responds`, by any curve | a number that the model keeps, a way of a frame in another, a length along a path                                                                                | steady                                     | sums                           |
| `rubs`                   | a number that the model keeps, a way of a frame in another, a length along a path                                                                                | steady                                     | several at once                |
| `bounds`                 | a number that the model keeps, a way of a frame in another, a place of a point, a distance, a length along a path, an angle between two axes, a value of a field |                                            | several at once, sums, lets go |
| `passes`                 | not taken                                                                                                                                                        |                                            |                                |
| `gives`                  | a number that the model keeps, a way of a frame in another, a place of a point, a length along a path, a value of a field                                        | steady, from a person, read from the model | several at once, sums          |
| `sets`                   | a way of a frame in another                                                                                                                                      | steady, by the time                        | several at once                |
