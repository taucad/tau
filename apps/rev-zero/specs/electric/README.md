# What is proved about electricity and magnetism

`core/src/electric` works out charge, current, magnets and circuits. `Electric.lean` proves the statements about physics that its shortcuts rest on. The rules that are not about physics are proved with Kani in `core/proofs/src/electric_proofs.rs`. Why it is done this way: [the decisions](../../docs/decisions/electricity.md).

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the file and the axioms a theorem may rest on. Lean's own library is all it uses.

## What holds

| Theorem                                         | In plain words                                                                                                        | Where the code uses it                            |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `behind_exact`                                  | A cube that a surface cuts passes on exactly what its two layers would, when the flow crosses them                    | `Space::layered`                                  |
| `behind_le_beside`                              | When the flow runs along them, the cube passes on too little and never too much                                       | The same                                          |
| `same_back`                                     | What one conductor does to another comes back the same                                                                | `Terminals::askew` shows how far a run is from it |
| `passes_ge_one`, `adds_at_most`, `passes_falls` | Iron never passes a field on less well than air, never adds more than it can, and does less the stronger the field is | `Kind::at`                                        |
| `round_helps`                                   | Asking iron again never makes the energy worse                                                                        | The rounds in `Magnets::new`                      |
| `all_is_paid`                                   | If as much comes out of each point of a circuit as goes in, all its parts together take nothing                       | `Trace::unpaid`                                   |
| `last_point`                                    | If every point but one balances, so does the last                                                                     | `Circuit` leaves out point 0                      |

## What is assumed or not proved

- **That these statements say what the Rust code does was checked by reading**, not by a tool.
- **Numbers here are exact fractions.** The code rounds.
- `round_helps` is about cubes that iron fills. In a cube that a surface cuts, the code asks for the field inside the iron, which the theorem does not cover. It takes as given that the energy lies under its tangents, which follows from `passes_falls` by calculus that Lean's own library does not have.
- **The solver is not proved**, and neither is that the grid is fine enough. `core/examples/electric.rs` compares both with formulas.
- **The steps of a circuit in time** are measured, not proved.
