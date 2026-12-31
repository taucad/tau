# What is proved about islands

`islands` in `core/src/protocol/wiring.rs` divides a circuit into parts that are worked out alone, so that an edit runs again only what it reaches. `Islands.lean` proves that this may be done. Why it is done this way: [the decisions](../../docs/decisions/electronics.md), D901.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the file and the axioms a theorem may rest on. Lean's own library is all it uses.

## What holds

For one state of a circuit of any size, with laws of any kind: a resistor, a diode, a transistor.

| Theorem                 | In plain words                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `whole_is_islands`      | An answer of the whole is an answer of each island, and one that answers each island is one of the whole                                    |
| `solved_alone`          | Answers of the islands that were worked out apart from each other fit together into an answer of the whole                                  |
| `volts_are_its_own`     | In that whole, an island has the volts of its own answer                                                                                    |
| `same_name_same_answer` | Two versions of a circuit with the same laws in an island and the same volts at its edge have the same answers there, whatever else differs |
| `bench_holds`           | There is such a circuit with two islands that share a load                                                                                  |

## Where it touches the code

The theorems begin from two statements. Kani proves both about the code (`core/proofs/src/wiring.rs`):

- The ends of a law that are not held are in one island, unless the law is a load (`one`): `an_edge_has_its_ends_in_one_island`.
- An island has every law with an end in it (`own`): `every_metal_with_a_law_has_an_island` gives each metal its island, and `islands` lists a law at the island of each of its ends.

## What is assumed or not proved

- **A load is given.** What it takes is one number in both islands that it reaches. What a part takes is nought while nothing holds one of its ends. So an island's name says of each load whether the island at its other end is held.
- **A held metal has its volts.** That a regulator still holds its output is a check of its input, and a result that stands on it waits for that check.
- **That a name holds these things** was checked by reading `core/src/electronics/keys.rs` and by the example `electronics_bench`. A name holds which ends lie on one metal and not the metals' numbers. That the numbers mean nothing is not in the theorem.
- **That a state has an answer, or only one**, is not said here.
