# What is proved about the bound of wiring

`bounds` in `core/src/protocol/wiring_rules.rs` says how many volts a metal can have without solving the circuit, and the rule of safety `survives` reads it. `Bound.lean` proves the statements that it rests on, and what the rules take a way to lead to. Why it is done this way: [the decisions](../../docs/decisions/electronics.md), D915 to D917.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the file and the axioms a theorem may rest on. Lean's own library is all it uses.

## What holds

A circuit is points and elements with their currents in one state. A level is a number of volts such that every point above it balances: no more leaves it through the elements than is put in there from elsewhere. That is where the level is at or above every held metal.

| Theorem                                                                        | In plain words                                                                                                                                                                                                                                            | Where the code uses it                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `crossing`, `crossing_back`                                                    | When every element only takes up power, no single element carries more across a level, downward, than all that is put in                                                                                                                                  | Every bound                                                   |
| `most`                                                                         | A point is above the level by at most what is put in times the ohms of a way of resistors from it to a point that is not above                                                                                                                            | `greatest held + put in x ohms`                               |
| `most_kept`                                                                    | Where nothing is put in, a point is not above the level when a chain leads from it to a point that is not above, of elements that carry some current whenever their near end is higher: a resistor, a diode from its anode, a part that always takes some | A side with nothing given, and `is_kept`                      |
| `least`, `least_kept`                                                          | The same from below, by turning every volt and current round                                                                                                                                                                                              | `least held - taken out x ohms`                               |
| `sides_state`, `source_is_a_join`, `most_own`, `most_own_kept`, `sides_turned` | Count each side's volts from its own source up. Then every law has the volts across it that it had, a source between two sides is a join, and every point still balances. So the theorems above hold for the circuit seen that way                        | A source whose minus is not held (`over`)                     |
| `reached`                                                                      | Going on through ways, as many rounds as there are sets, finds a set exactly when a chain of ways leads to it                                                                                                                                             | `reach`, which `logic-supply` and the rules of signals follow |

## What is assumed or not proved

- **That these statements say what `bounds` does was checked by reading**, and by the example `wiring_rules`, which compares it with exact solutions of small random circuits in CI, not by a tool.
- **Numbers here are exact fractions.** The code rounds.
- **A state is taken as given**: its volts and currents. That a circuit has one is not proved here.
- **What a regulator's rail can be lifted to** rests on the least draw of its module hanging on the rail. That is said of the world and is not in these theorems.
- **A capacitor** to the ground or to a source is taken to start at that metal. What happens over time is outside these theorems.
