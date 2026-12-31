# Decisions: tones, buckling, shaking and knocks

Which tones a part rings at, how the air in a hollow sounds, at what load a thin leg gives way, and what a motor or a fall does to a part. All of it works on the engine of [analyses](analyses.md).

## D388: The lowest modes are looked for all together, coarse grids first

Tones, sound in a hollow and buckling are one question to the engine: for which shapes do the springs of the grid and its mass (or what presses in it) act alike but for a number? `rings` and `buckles` in `core/analysis/src/modes.rs` ask it.

The trial solved the whole problem again and again, 764 steps for the first four tones of a bracket. Now each shape gets one step of the runner at a time, and the best mixes of all shapes, of their new ways and of the ways they went last are taken (block conjugate gradients after Knyazev). The search begins on a coarse grid with shapes made of chance, always the same ones, and goes on to the next finer one. The same bracket takes 46 steps, and 7 more on the coarser grids.

- **A runner needs nothing new.** It is asked for a correction that may be as bad as it likes, and stops after one step. So a graphics processor that can solve can do this too.
- **A part that nothing holds rings too**, like a tuning fork in the air. Everything is drawn back a little by its own mass, which adds the same to every size and is taken off again. Moving as a whole is taken out and is not given as a tone.
- **A tone says how far off it may be on its grid.** That is an estimate, from what the last step still brought. A search that is stopped early gives a tone that is too high, never one that is too low.
- **No one can say for sure that no tone was missed.** The search takes a few shapes more than asked for, which makes it unlikely.

### The air in a hollow

A study of sound gets walls, and has to find the hollow itself (`core/analysis/src/hollow.rs`). Air is in a hollow where the part is on at least four of its six sides along x, y and z. So the inside of a mug counts, and the corner of a bracket does not.

- **The air in front of a mouth is part of the sum**, in a ball a little wider than the mouth, because it swings along and makes the tone lower. At the edge of the ball the sound spreads as it does from a small source. This gives the end of a pipe its known extra length without a formula for the shape of a mouth.
- **A thin wall stays tight.** Where no cube is full, the one that the wall fills most is shut. And two cubes of air that meet at an edge or a corner only are never both kept, since sound would get through there. Kani proves that for every way eight cubes can lie round a node.
- **What does not ring is not told.** From what goes out of the mouths follows how long a tone lasts. A flat bowl has none, and a mug gets a sentence that it dies out soon. How long it lasts is a guide only, within about half.

### Studies

`core/src/study/ring.rs` answers `tones`, `sound` and `buckling`. It halves the cubes until the lowest number would change by less than half of the accuracy that was asked for, and says what the last step still changed. The first grid begins where the part does, and its cubes fit into the thinnest side: a strip 4 mm thick is then within 1% with two cubes. Without that, seven were not enough.

Three tones are told, each with its shape. A picture of a swinging part shows it at 5% of its length, because a tone has no size of its own. A study in which nothing can give way sideways has no number, and a sentence that says so.

## D389: Buckling is where a perfect part gives way

`buckles` says how many times its load a part can take, with the stress of the load in the middle of each cube. A real part is never quite straight and may yield first, so it takes less. Whoever shows the number has to say so, and has to compare the stress with the material's strength too. A part that is pulled gives no answer, because it does not give way.

## D390: Shaking and knocks are added up from the tones

Each tone answers like one mass on one spring, for which the movement is known exactly (`core/analysis/src/response.rs`). So a knock of any form costs no solve once the tones are there. `carried` says which share of the mass goes with the tones that were found; when it is far below 1, more of them are needed. A part that hits another, or bends for good, is MuJoCo's work: its force over time can be put in as a knock.

What the tones that were not looked for would add is not dropped: the part also hangs back as one piece would, and that is added as if it followed at once (Lean, `as_a_load`). The hardest moment is then looked at closely as a study of strength, with a pull at each place for its mass.

| Asked                                                    | Taken when nobody says                                                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| How fast it stops swinging (`fades`)                     | What the table says of the material, and at least 1%, because what holds it takes some too. The answer says so |
| How far off that can be                                  | What half as much would do to the answer is added to how far off it is                                         |
| Something heavy on the part, such as a camera (`weighs`) | It moves along and does not stiffen the part                                                                   |
| The speed of a motor, when it is not known (`sweep`)     | The worst speed there is                                                                                       |
| How long a fall takes to stop                            | Always asked for: 1 ms is stone, 3 ms wood, 10 ms carpet. It lands flat and does not jump up again             |

One load shakes at a time, since what two of them do together depends on which one is ahead. A study with several is refused, and told to put each in a mix of its own.

## What is proved, and what is compared

| What                                                                                                                                                                                                                                                                                               | How                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Tones come out only when each that was asked for is good, never after a stop, and every search ends                                                                                                                                                                                                | Kani, `core/proofs/src/analysis_proofs.rs`, on the source that ships                              |
| A tone is never under the lowest one; drawing a part back and taking that off again is exact; moving as a whole has no mass in common with a tone; a part that stands at one load stands at every smaller one; the share that is carried is at most 1; the formula for shaking solves its equation | Lean, `specs/modes/Modes.lean`, for exact fractions. It was compared with the Rust source by hand |
| No sound gets through a wall at a corner of cubes; what a grid is said to be off by is what its last step changed, or half of it when the steps shrink fast                                                                                                                                        | Kani, `core/proofs/src/analysis_proofs.rs`                                                        |
| A study stops at a grid only when two grids agree; a finer one is begun only when it fits; a tone that lasts longer is never heard less                                                                                                                                                            | Kani, `core/proofs/src/study_places.rs`                                                           |
| A knock is followed until nothing of it is left to come; a speed so high that the tones say nothing of it is refused; a swing always fades                                                                                                                                                         | Kani, `core/proofs/src/study_places.rs`                                                           |
| Whole studies of a camera on a post and of a tongue in a case that falls, against formulas for one mass on one spring                                                                                                                                                                              | `core/examples/shake_studies.rs`, which CI runs                                                   |
| Whole studies of a strip, a leg, a mug, a bottle and a pipe in three parts                                                                                                                                                                                                                         | `core/examples/ring_studies.rs`, which CI runs                                                    |
| Tones, buckling, shaking, knocks and hollows                                                                                                                                                                                                                                                       | `core/analysis/examples/rings.rs`, which CI runs. Each row has a formula and a band               |

The search itself is not proved, and neither is that the lowest tone was found.

## Known limits

- What a load does to the tones of a part, as with a string that is pulled tight, is not counted.
- Tones and buckling are for one part of one material. Several parts that ring together are not worked out.
- Walls are hard for the air in a hollow, and air that rubs in a gap below about 1 mm is not slowed down.
- A hollow that lies askew and is open at its side can be missed when the part is on fewer than four sides of it along x, y and z.
- What holds a shaken part moves as one piece. A thin wall that shakes along is not counted, nor is a second part that hits the first.
- When a load gives way is for a perfect part. Nothing here says when the material yields first.
