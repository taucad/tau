# Decisions: electricity and magnetism

Charge between conductors, current through a solid, magnets and coils, and circuits. The code is in `core/src/electric`. The charter is `research/rev0-analyses-charter.md` in Tau Brain (E1 to E4).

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

A study of a circuit (`core/src/study/circuit.rs`) names a component in `of`, such as LED1, and pins or nets in `on`, such as R1.1 or GND. The words that it may use are in `words.rs`.

- Without `seconds` it is followed until it comes to rest. How long that takes is worked out from the resistors, capacitors and coils together, which is more than any of them needs. What is switched or swings never rests, so there `seconds` has to be said.
- It is at rest once every voltage stays within 2% of where it ends. That is believed only when it was followed for twice as long.
- Everything is worked out twice, the second time ten times as strictly. What that changes is how far off a number can be. A swing is looked at 72 times in each turn, so its peak is missed by less than 0.1%.
- Each component is coloured by the heat that it makes.

## Charge, current and magnets as studies

`core/src/study/electric.rs` answers studies of charge, of current and of magnets, for the app, the assistant and scripts ([studies.md](studies.md)). Studies of circuits are above. A study of magnets cannot have a coil yet.

- **Every place at a voltage is solved alone, at 1 V.** So more volts, more amperes and another mix cost no solve.
- **Charge**: a whole part is at a voltage, by its name. Metal that is not named takes the voltage that the field gives it. The answer is the capacity, the strongest field, and at how many times these volts a spark goes through.
- **Current**: a place where it goes in or out has one voltage all over, as under a bolt. What does not conduct is left out, and the answer says so. The answer is the resistance, the loss, the volts it costs, and the most current for its area.
- **Magnets**: a load says which way the north of a magnet looks, and the table of materials how strong it is. Steel comes with what fills it, and what a field hardly notices, such as aluminium, counts as air. The answer is the pull on the first magnet and the strongest field. Every mix is solved, because steel fills up.
- **A pull needs a gap of about two cubes.** Where the gap is narrower on every grid, the answer has no pull, and a study with a limit on it is refused. Nothing is proved for a pull, so a limit on it always comes out as too close to say.
- **Air is left only round what a magnet notices**: half as much as the largest size of the magnets and the steel. A wooden door does not make the grid coarser.
- **Three examples of the app bring a study with them**: a bus bar, a touch pad and a magnetic catch. CI answers them with the others (`content_studies.rs`).
- **It ends at the first grid where the numbers have settled**, and never before the third. Two coarse grids can agree by chance: for a ball in a ball they were 0.6% apart and 3.9% off. How far off the grid is stays an estimate: there it says 1.8%, and 2.0% is true.
- **The strongest field and the most current do not decide that**, because at a sharp edge both grow with every finer grid. Each comes with its own estimate.

## D399: What is proved, and what is compared

| What                                                                                                                              | How                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Cut cubes, conductors that act on each other, iron that fills up, who pays in a circuit                                           | Lean, `specs/electric/Electric.lean`                                                                    |
| A wire joins its two ends and nothing else; only a good step in time is kept, and halving ends; conductors that touch are refused | Kani, `core/proofs/src/electric_proofs.rs`, on the source that ships                                    |
| What conducts, what a magnet notices, when a current flows, and where a bound may be claimed; when a grid is fine enough          | Kani, in the same file and in `core/proofs/src/heat.rs`; the studies run these very rules               |
| When a circuit is at rest, and that waiting for it ends                                                                           | Kani, `core/proofs/src/electric_proofs.rs`                                                              |
| Whole studies of circuits: a capacitor, a coil, a lamp, two resistors, a switched and a swinging voltage                          | `core/examples/circuit_studies.rs`, which CI runs, within 2% of formulas                                |
| Cable, ball, plates; a bar with a step and one askew; magnets, iron, a coil; five circuits                                        | `core/examples/electric.rs` and `electric_studies.rs`, which CI runs. Each row has a formula and a band |

The solver itself is not proved, and no text may say so. For a capacity, a resistance and a loss, the answer comes with a proved limit on how far it can be off on its grid: from the bound for heat ([heat.md](heat.md), D386), which is the same sum, and `mix_off` and `turned_off` in `Electric.lean`. There is none for a field, for the most current at a place, for magnets, or when amperes are given at more than two places.

## Known limits

- **At rest only.** No skin effect, no induction, no radio.
- **The strongest field at a round surface comes out 6 to 8% too high** at a ball ten to twenty cubes across, so a spark is said to come a little early. Its bands were 5% and 8% at first, and were widened to 8% and 10% after this was seen.
- **Air breaks down at 3000 V/mm here**, which is right for even gaps of about a centimetre. A shorter gap takes more, and a point or an edge less.
- **Magnets do not weaken**, neither when hot nor in a strong field against them.
