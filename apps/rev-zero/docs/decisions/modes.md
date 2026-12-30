# Decisions: tones, buckling, shaking and knocks

Which tones a part rings at, how the air in a hollow sounds, at what load a thin leg gives way, and what a motor or a fall does to a part. All of it works on the engine of [analyses](analyses.md).

## D388: The lowest modes are looked for all together, coarse grids first

Tones, sound in a hollow and buckling are one question to the engine: for which shapes do the springs of the grid and its mass (or what presses in it) act alike but for a number? `rings` and `buckles` in `core/analysis/src/modes.rs` ask it.

The trial solved the whole problem again and again, 764 steps for the first four tones of a bracket. Now each shape gets one step of the runner at a time, and the best mixes of all shapes, of their new ways and of the ways they went last are taken (block conjugate gradients after Knyazev). The search begins on a coarse grid with shapes made of chance, always the same ones, and goes on to the next finer one. The same bracket takes 53 steps, and 7 more on the coarser grids.

- **A runner needs nothing new.** It is asked for a correction that may be as bad as it likes, and stops after one step. So a graphics processor that can solve can do this too.
- **A part that nothing holds rings too**, like a tuning fork in the air. Everything is drawn back a little by its own mass, which adds the same to every size and is taken off again. Moving as a whole is taken out and is not given as a tone.
- **A tone says how far off it may be on its grid.** That is an estimate, from what the last step still brought. A search that is stopped early gives a tone that is too high, never one that is too low.
- **No one can say for sure that no tone was missed.** The search takes a few shapes more than asked for, which makes it unlikely.

## D389: Buckling is where a perfect part gives way

`buckles` says how many times its load a part can take, with the stress of the load in the middle of each cube. A real part is never quite straight and may yield first, so it takes less. Whoever shows the number has to say so, and has to compare the stress with the material's strength too. A part that is pulled gives no answer, because it does not give way.

## D390: Shaking and knocks are added up from the tones

Each tone answers like one mass on one spring, for which the movement is known exactly (`core/analysis/src/response.rs`). So a knock of any form costs no solve once the tones are there. `carried` says which share of the mass goes with the tones that were found; when it is far below 1, more of them are needed. A part that hits another, or bends for good, is MuJoCo's work: its force over time can be put in as a knock.

## What is proved, and what is compared

| What                                                                                                                                                                                                                                                                                               | How                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Tones come out only when each that was asked for is good, never after a stop, and every search ends                                                                                                                                                                                                | Kani, `core/proofs/src/analysis_proofs.rs`, on the source that ships                              |
| A tone is never under the lowest one; drawing a part back and taking that off again is exact; moving as a whole has no mass in common with a tone; a part that stands at one load stands at every smaller one; the share that is carried is at most 1; the formula for shaking solves its equation | Lean, `specs/modes/Modes.lean`, for exact fractions. It was compared with the Rust source by hand |
| Tones, buckling, shaking, knocks and hollows                                                                                                                                                                                                                                                       | `core/analysis/examples/rings.rs`, which CI runs. Each row has a formula and a band               |

The search itself is not proved, and neither is that the lowest tone was found.

## Known limits

- A leg one or two cubes thick takes about 100 steps, because coarser grids stand for it badly.
- What a load does to the tones of a part, as with a string that is pulled tight, is not counted.
- An open end of a pipe or box sounds at its rim. The air outside, which makes a real pipe sound a little lower, has to be part of the grid if it is to count.
