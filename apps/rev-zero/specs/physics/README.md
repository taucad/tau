# What physics is made of, and what is proved about it

One small vocabulary for all physics of Rev0: a trial, a study, a circuit and what a hand does. Why it is as it is: [the decisions](../../docs/decisions/physics-words.md). The charter is in taucad/tau-brain (`research/rev0-physical-representation-charter.md`).

## Run it

```sh
scripts/specs.sh quick          # with all the other proofs
node specs/physics/tie.ts       # are the words still the words of the program?
mathlib/check.sh                # what needs the real numbers: energy over time, roots, named curves
```

`expected.json` names the files, each after those it imports. Lean's own library is all they use, over any ordered field. A new file is added there and to `tie.json`, stays in the namespace `Phys`, and ends with one `#print axioms` line for each theorem.

## What a person has to read

| Definition                       | Says                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `Seen`, `Measure`                | What geometry gives: a value, how it changes with each coordinate, and multiples and sums of such     |
| `Law`, `Law.admits`, `Law.Sound` | The seven laws, which efforts answer each, and when one cannot make energy                            |
| `Element`, `Solves`              | Some measures with a law, and what a model means: every law is kept and the efforts cancel            |
| `Signal`, `Part`, `Holds`        | Numbers that change, parts that begin and end, and what a written model means at a moment             |
| `Written`                        | When a written model can be read at all                                                               |
| `Pieces`                         | How a curve is stored                                                                                 |
| `Element.Jumps`                  | What landing does                                                                                     |
| `Solver`, `hand`                 | A solver is given a whole model, or the parts that it does not take are named                         |
| `Everyday.lean`                  | Each word of the app as parts of the core. The `says` and `Locks` beside the theorems say it directly |

## What holds

| Theorem                                           | In plain words                                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `power_balance`, `second_law`                     | What comes in is what is kept and what is lost, and nothing is ever lost backwards              |
| `motion_is_one`                                   | A model at a moment has one motion, even where it has several ways to share a weight            |
| `law_total`, `rubs_answers`                       | No law is ever stuck                                                                            |
| `solves_through`, `solves_back`, `admits_inUnits` | Neither the choice of coordinates nor that of units changes what a model means                  |
| `given_is_all`, `refusal_names`                   | A solver gets all that was said, or a refusal that names what it does not take                  |
| `letting_go_loses`, `jump_loses`                  | Neither breaking nor landing makes energy                                                       |
| `energy_over_time`, `left_alone_never_gains`      | The same over time, in the real numbers                                                         |
| `table_is_mixes`                                  | Any table of stiffnesses that takes work is some springs, each on a mix of ways                 |
| `written_drops_nothing`, `refused_has_no_form`    | What the writer gives the solver is the whole drive, and it refuses only what no form can carry |

## What it does not say

- That a solver answers rightly. That is measured, with worked cases.
- That what geometry gives (`Seen`) is right for a real path or a real gap. It is assumed here.
- That the Rust code writes these parts. `tie.ts` compares names and units only, until the core has the types.
- Free surfaces of a fluid and matter whose density changes are not in it.
