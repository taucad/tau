# What is proved about the bound of wiring

`bounds` in `core/src/protocol/wiring_rules.rs` says how many volts a metal can have without solving the circuit, and the rule of safety `survives` reads it. `Bound.lean` proves the statements that it rests on. Why it is done this way: [the decisions](../../docs/decisions/electronics.md), D915.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the file and the axioms a theorem may rest on. Lean's own library is all it uses.

## What holds

A circuit is points and elements with their currents in one state. A level is a number of volts such that every point above it balances: no more leaves it through the elements than is put in there from elsewhere. That is where the level is at or above every held metal.

| Theorem | In plain words | Where the code uses it |
| --- | --- | --- |
| `crossing`, `crossing_back` | When every element only takes up power, no single element carries more across a level, downward, than all that is put in | Every bound |
| `most` | A point is above the level by at most what is put in times the ohms of a way of resistors from it to a point that is not above | `greatest held + put in x ohms` |
| `most_kept` | Where nothing is put in, a point is not above the level when a chain leads from it to a point that is not above, of elements that carry some current whenever their near end is higher: a resistor, a diode from its anode, a part that always takes some | A side with nothing given, and `is_kept` |
| `least`, `least_kept` | The same from below, by turning every volt and current round | `least held - taken out x ohms` |

## What is assumed or not proved

- **That these statements say what `bounds` does was checked by reading**, and by an attack with exact answers (the electronics charter has its counts), not by a tool.
- **Numbers here are exact fractions.** The code rounds.
- **A state is taken as given**: its volts and currents. That a circuit has one is not proved here.
- **What a regulator's rail can be lifted to** rests on the least draw of its module hanging on the rail. That is said of the world and is not in these theorems.
- **A capacitor** to the ground or to a source is taken to start at that metal. What happens over time is outside these theorems.
