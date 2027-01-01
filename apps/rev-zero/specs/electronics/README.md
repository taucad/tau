# What is proved about islands, corners and ways

`islands` in `core/src/protocol/wiring.rs` divides a circuit into parts that are worked out alone, so that an edit runs again only what it reaches. `Islands.lean` proves that this may be done. `core/src/electronics/study.rs` then works an island out at the ends of its ranges only, and `Corners.lean` proves that this is enough. `Moments.lean` is about what is said without working a circuit out. Why it is done this way: [the decisions](../../docs/decisions/electronics.md), D901 and D922.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the files and the axioms a theorem may rest on. Lean's own library is all it uses.

## What holds

For one state of a circuit of any size, with laws of any kind: a resistor, a diode, a transistor.

| Theorem                 | In plain words                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `whole_is_islands`      | An answer of the whole is an answer of each island, and one that answers each island is one of the whole                                    |
| `solved_alone`          | Answers of the islands that were worked out apart from each other fit together into an answer of the whole                                  |
| `volts_are_its_own`     | In that whole, an island has the volts of its own answer                                                                                    |
| `same_name_same_answer` | Two versions of a circuit with the same laws in an island and the same volts at its edge have the same answers there, whatever else differs |
| `bench_holds`           | There is such a circuit with two islands that share a load                                                                                  |

For an island at rest of any size, made of ohms, given differences of volts and given amperes, with any number of ranges:

| Theorem           | In plain words                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `between`         | Move one number from one value to another, and the answer goes on a straight line from the one answer to the other               |
| `corners_are_all` | The volts, the amperes and any sum of them lie, for every value within the ranges, between the least and the most of the corners |
| `one_answer`      | Metals that ohms and given differences lead to from the ground have one voltage                                                  |
| `one_inside`      | Where the corner with the least ohms has one answer, every state within the ranges has one                                       |
| `two_numbers`     | From two pins an island is an open voltage and ohms that are never below nought                                                  |
| `power_most`      | No more power goes into two pins than the square of the open voltage over four times those ohms                                  |
| `one_diode`       | Where one answer has the volts of a diode within its range, no other answer has them elsewhere                                   |
| `draws_in_full`   | A part takes its stated current as long as nothing could pull its supply below its return, whatever parts take from nought up    |
| `divider_holds`   | There is such an island                                                                                                          |

For any number of capacitors side by side between the same two metals, each with ohms of its own, and for as many steps of time as one likes:

| Theorem             | In plain words                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `mean_within`       | What several pull at together has volts between the least and the most of theirs                                                        |
| `stays_within`      | The volts of each capacitor, and those of the metals, never leave what the capacitors had at first and what the rest alone brings there |
| `falls_no_further`  | A capacitor that loses no more than so many volts in a second has lost no more than that times the seconds                              |
| `greatest_at_first` | A source gives the most while all capacitors are empty, and the loads add no more than what they take                                   |

For a way of any length from a pin to a metal that has its volts:

| Theorem            | In plain words                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `carries_no_more`  | What flows along it times all its ohms is no more than the volts between its ends, whatever diodes on it keep                          |
| `carries_at_least` | Where the diodes keep no more than is stated up to their current, either that current flows or the ohms use up all volts that are left |

## Where it touches the code

The theorems of islands begin from two statements. Kani proves both about the code (`core/proofs/src/wiring.rs`):

- The ends of a law that are not held are in one island, unless the law is a load (`one`): `an_edge_has_its_ends_in_one_island`.
- An island has every law with an end in it (`own`): `every_metal_with_a_law_has_an_island` gives each metal its island, and `islands` lists a law at the island of each of its ends.

## What is assumed or not proved

- **Time goes in steps.** In one a capacitor goes some share of the way to the volts at its metals. That a real one does so, however small the steps, is the ordinary equation of a capacitor behind ohms and not in Lean.
- **A load is given.** What it takes is one number in both islands that it reaches. What a part takes is nought while nothing holds one of its ends. So an island's name says of each load whether the island at its other end is held.
- **A held metal has its volts.** That a regulator still holds its output is a check of its input, and a result that stands on it waits for that check.
- **That a name holds these things** was checked by reading `core/src/electronics/keys.rs` and by the example `electronics_bench`. A name holds which ends lie on one metal and not the metals' numbers. That the numbers mean nothing is not in the theorem.
- **That a state has an answer** is not proved. The solver finds one at each corner, puts it back into every equation, and uses no other. That an island with several diodes has an answer within their ranges is argued in D923 and not proved.
- **That the solver's sums are this list of laws** is Kani's: `core/proofs/src/circuit_study.rs`.
