# Decisions: strength

Whether a part holds: how far it bends, where it is stressed hardest, and what that would do to it. The hardest place is found in `core/analysis` (`part.rs`, `sharp.rs`, `surface.rs`, `closer.rs`, `worst.rs`), and what it means for a material in `core/src/strength.rs`. The rules of what may be said are in `core/src/protocol/strength.rs`.

## D349: Nothing says that a part is safe

There are four answers (`StrengthState`): under what the material takes, over it, too close to tell, and unknown. A part is called under or over only when every number that the true one could be says the same. Kani proves that for all numbers, and that more load never makes an answer better.

Unknown is an answer too. It is given when the number still grew at the last look, when a material that breaks without bending first has a sharp inner corner at its hardest place, and when such a material is pressed harder than it can be pulled. The table does not say how much more it takes then.

## D350: A material gives way in the first of three ways

- **It stays bent**, once the even pull that would strain it as much reaches its yield strength (von Mises).
- **It breaks**, once the hardest pull in any direction reaches its tensile strength.
- **Two layers part**, or two fibres of wood, once the pull across them reaches the strength across them. Sliding counts as √3 times a pull. Nobody measures it, and this is on the careful side.

So chocolate and aluminium need no switch between them: each has the strengths that it has. A part that takes its load two times is said to take it two times, and the load itself follows from that.

## D381: The stress at a surface is read from the movements round it, and has to fit what is known there

Half of what can go wrong is at the surface, and that is where a part gives way. The middle of a cube says little about it: beside a hole eight cubes across it came out a quarter too low.

1. **The cubes that the surface cuts are made exact** (`sharpen`). Taking such a cube for a thinner one gave a noise of 8 to 17% that a finer grid did not cure. Now its stiffness is worked out from the shape that is left of it. That takes about four times as long as a plain solve.
2. **Round each bit of the surface a smooth movement is fitted** to the nodes, one that is in balance inside and that pulls at the surface with exactly what is known to pull there. The stress follows from it.

We also tried only a finer grid, and carrying the values from the inside on to the surface. Both left the noise.

## D382: Only the hardest place is looked at closely, until its number stays

A small box round the place is solved again with cubes half as wide, and a smaller one in that, up to four times. Its border moves as the coarser answer says. So a fine grid is paid for only where it counts. Up to six places are looked at once, because the hardest place of a coarse answer need not be the hardest one, and only the one that leads is followed further. A tight bend counts as up to four times harder than it seems until it has been looked at, because cubes that are wide against a groove hardly see the stress in it. Kani proves that the search ends, and that a number counts as settled only when the last look changed it by no more than was asked.

**At a sharp inner corner, and at the edge of where a part is held, it would never stay**: on paper the stress there has no limit. There the face is read at 0.4 and at once the thickness of the wall away, and the line through the two goes on to the corner. That is the rule for welds (International Institute of Welding). At a sharp corner it suits what bends before it breaks, and for everything else the answer is unknown. The edge of where a part is held is no corner of the part, so there it is read for every material.

## D383: Each load is solved by itself, and the mix of them is made exact at the end

The answers to the single loads add up, so a new mix starts almost at its goal. Only the last step, from the plain cubes to the exact ones, is made for each mix. A mix that was added up and the same one solved from nothing differ by less than 0.1%.

How far off a bend can be comes from a second solve with cubes twice as wide, which costs an eighth, and is never said to be less than 0.5%. How far off a stress can be is that and what the last look changed, because a part that bends otherwise on a coarser grid also passes its load on otherwise. Another 4% come on top, which is the most that the known answers below were off once a number had settled. Beside an edge it is 8% on top. What holds a part also keeps it from growing narrower there, and that hides up to 6% of the stress.

## D384: How often a load can be put on is read between two trials, and never beyond them

Between two trials the line is straight when both are drawn in powers of ten (Basquin). A load that is put on and taken off swings by half of itself round the other half, and that counts for more than swinging round nothing (Goodman). Above the hardest trial the answer is "fewer than that one", and below the gentlest "at least as many". Kani proves for up to four trials that the right two are picked. Pieces that are alike break after numbers that differ several times over, so the number is an "about".

## What is proved, and what is compared

| What                                                                                                                                                               | How                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Under and over hold for every number that the true one could be; more load is no better                                                                            | Kani, `core/proofs/src/strength.rs`            |
| Under is never said where a place is crushed, a corner is sharp in a brittle material, or a doubt has no end; the nearest way to give way is the one that is named | Kani, `core/proofs/src/strength.rs`            |
| The two trials that are read between lie to both sides of the stress                                                                                               | The same file                                  |
| The search for the hardest place ends, and what counts as settled                                                                                                  | Kani, `core/proofs/src/look_proofs.rs`         |
| The stress at a surface, and what a part takes                                                                                                                     | Not proved. Compared with formulas, as follows |

| Case                                                   | Known from                  | Furthest off | Band |
| ------------------------------------------------------ | --------------------------- | ------------ | ---- |
| Beside a hole, 5 to 9 cubes across it                  | Howland                     | 3.5%         | 5%   |
| Beside a hollow ball, 8 cubes across it                | Goodier                     | 1.3%         | 5%   |
| A bent bar askew to the grid, also at its wall         | Beam formula                | 1.7%         | 5%   |
| A bent strip one cube thick                            | Beam formula                | 0.5%         | 2%   |
| Inside the radius of an angle                          | Winkler, which is only near | 1.4%         | 12%  |
| A pipe with pressure inside                            | Lamé                        | 3.3%         | 5%   |
| The bore of a disc that spins                          | Formula for a ring          | 1.9%         | 5%   |
| A block that hangs by its own weight                   | Weight below                | 3.0%         | 4%   |
| The load at which a wall hook stays bent               | Beam formula                | 6.0%         | 15%  |
| The load at which a chocolate bar snaps                | Beam formula                | 1.0%         | 15%  |
| Three mixes of three loads on a shelf                  | Each solved afresh          | below 0.01%  | 0.1% |
| A print pulled along, across and halfway to its layers | Formula for each direction  | 3.6%         | 5%   |
| Wood pulled along and across its grain                 | Formula for each direction  | 3.6%         | 5%   |

`cargo run --release -p rev-zero-analysis --example holds` and `cargo run --release --example strength` make this table, and CI fails when a row leaves its band.

## Known limits

- A part has one material. Parts that touch are not looked at together.
- Everything is small: a part that bends far, or that goes on carrying after it has given way, is outside of this.
- A part that is held cannot let go of what holds it. A screw or a shelf that lifts off is not seen.
- A hook gave way 6% later than its formula says. So near the edge of where a part is held the answer can be on the bold side. How far off it says that it can be covers this, and the example checks that it does.
- A groove or a gap that is narrower than two cubes is bridged by them. The stress in it is then found by the closer look, and how far off it can be grows to a fifth or a third.
- A long thin part takes about ten times as many steps as a block.
- What keeps its volume, such as rubber or chocolate, is taken as a little softer against being pressed from all sides (a Poisson's ratio of at most 0.45). Shut in on all sides it comes out too soft.
- Nothing has run on a phone yet.
