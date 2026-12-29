# Decisions: electricity and magnetism

Charge between conductors, current through a solid, magnets and coils, and circuits. The code is in `core/src/electric`. The charter is `research/rev0-analyses-charter.md` in Tau Brain (E1 to E4). Nothing in the app calls it yet.

## D396: Charge, current and magnets are the same sum as heat, and use the engine's grid

- **The space round a part is on the grid too**, because the field is there. Beyond the box the field goes on falling as that of a charge or a magnet does, so a little room is enough: a ball alone in the world has the same capacity with 5 and with 10 mm of room round it.
- **A cube that a surface cuts counts as layers one behind the other.** That is exact when the field crosses the surface, as it does at every conductor. So a gap narrower than a cube is right, and a surface need not lie on the grid. Where the field runs along the surface it is a little too low.
- **Places at a voltage are solved one by one**, each at 1 V with the others at 0. Any mix of volts and amperes is then an addition.
- **The pull on a part** is what the field carries through a shell of empty cubes round it. A part closer than about two cubes to another one gives no number for it, in place of a wrong one.
- **The field at a conductor** is carried on to its surface from one and a half and three cubes above it, because the cubes on the surface show the steps of the grid. At a sharp edge there is no true value: there it grows with a finer grid.

## D397: A magnet needs one number for each node, also with coils

The usual way needs three numbers for each node, or a sum over every wire for each cube. Here a coil counts by the current that goes round each place inside it, for each metre of its height. What is left is one number for each node, so magnets run on the same engine as heat, and later on the same graphics processor. For now coils are round, and at rest.

Iron fills up. How well it passes the field on is asked again after each solve, until the field stays as it is, about 25 rounds for a steel ball in 1 T. Two numbers describe a steel: how well it passes a weak field on, and the most it can add. The first differs from batch to batch. A magnet 1 mm from a 4 mm plate pulls the same within 3% whether it is 500 or 2000.

## D398: Circuits are worked out by a small solver of our own, not by ngspice

Tau's own simulators, ngspice and spicey, run in JavaScript and WebAssembly inside tscircuit, which this app does not have. ngspice itself is mostly under a BSD licence. But its reader of parameters and one of its two solvers are under the LGPL, and one of its models is under the GPL (its `COPYING`, read on 2026-12-29). An app from the App Store cannot give what the LGPL asks for without work on each release, so those parts would have to be cut out.

What Rev0 needs today is small: resistors, capacitors, coils, diodes, lamps, sources and switches. That is one file. It takes long steps where little happens and short ones where much does, and adds up who pays for the energy. **Transistors, amplifiers and chips are not in it.** If boards need them, ngspice without those parts is the next thing to try.

`Board` reads the circuit from the Circuit JSON of a board. What feeds the board is not in the file, and what a chip does is not either, so whoever asks has to say that, and what was assumed is in `assumed`.

## D399: What is proved, and what is compared

| What                                                                                                                              | How                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Cut cubes, conductors that act on each other, iron that fills up, who pays in a circuit                                           | Lean, `specs/electric/Electric.lean`                                          |
| A wire joins its two ends and nothing else; only a good step in time is kept, and halving ends; conductors that touch are refused | Kani, `core/proofs/src/electric_proofs.rs`, on the source that ships          |
| Cable, ball, plates; a bar with a step and one askew; magnets, iron, a coil; five circuits                                        | `core/examples/electric.rs`, which CI runs. Each row has a formula and a band |

The solver itself is not proved, and no text may say so. An answer has no proved bound yet: the check of the engine (charter, A5) will give one.

## Known limits

- **At rest only.** No skin effect, no induction, no radio.
- **The strongest field at a round surface comes out up to 6% too high** at a ball ten cubes across, so a spark is said to come a little early.
- **Air breaks down at 3000 V/mm here**, which is right for even gaps of about a centimetre. A shorter gap takes more, and a point or an edge less.
- **Magnets do not weaken**, neither when hot nor in a strong field against them.
