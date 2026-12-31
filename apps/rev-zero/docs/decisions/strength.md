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

## D661: How far a part bends is read on the part, not on the grid round it

The corners of a cube that the surface cuts lie outside of the part. How far a part bends used to be the most that any such corner moved. Where a part mostly bends, that is nearly the same. Where it turns, a corner outside moves further than anything that is there: a round bar of 10 mm that is twisted was said to move 17% too far, which was one cube more than its radius. Now only places of the part count: its own corners, the bits of its surface, and the corners of the cubes that it fills. The same bar is off by 0.3%.

## What a study of strength answers

A study of the kind `strength` names a part, what holds it, what pulls at it and how the loads come together. It is answered with how many times the part takes its load (`safety`), the hardest stress and its place, how far the part bends, and what it weighs, for each mix. The number comes with how far off it can be, with sentences on what was found that no number says ("It breaks under this load."), and with others on everything that was assumed. Nobody has to ask for a limit: whether the part takes its load at all is always said.

- **The sums are checked, the grid is estimated.** The proved check of an analysis (`docs/decisions/analysis-check.md`) bounds what the solver left undone. Prints with a stiffness across their layers have no such bound yet, and then the study says "unknown" there. What the grid does is an estimate from a coarser one and a closer look.
- **A part can be drawn as several pieces.** OpenSCAD's `union` leaves them apart in the drawing. They are joined to one solid first, because where two overlap there is material once. All pieces of a neighbour count when it presses on the part.
- **Prints stand as they are drawn**, so their layers lie flat, and the grain of wood runs along its longest side. The study says so.
- **Nothing is solved twice.** Another size of a load, another mix or another limit costs no solve.

Most studies take 1 to 5 seconds on four processor cores in a cloud machine. A thin strap with three loads takes 20.

### The examples in the app

Each has its question in `studies/`. The bands are those of the charter for analyses. The formulas were chosen with the models in hand, and the wheel and the bottle were changed until a formula applies to a part of them.

| Example           | Question                                        | Formula                                                 | Off  | Band |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------- | ---- | ---- |
| Steel bracket     | A full shelf, and somebody who leans on it      | A held arm with an even load, in its middle             | 0.3% | 5%   |
|                   |                                                 | A curved bar (Winkler) in its bend, which is only near  | 5.9% | 12%  |
| Wall hook         | How many heavy coats it takes                   | A held round bar                                        | 1.0% | 5%   |
|                   |                                                 | The load at which it yields at the plate                | 7.5% | 15%  |
| Snap clip         | How often it can be pressed open                | A held flat bar                                         | 0.4% | 5%   |
| Gas bottle        | What 100 bar do to its wall                     | A thick pipe closed at both ends (Lamé)                 | 2.3% | 5%   |
| Flywheel          | Whether it stays whole at 12,000 turns a minute | A flat disc that spins                                  | 2.0% | 5%   |
| Printed hook      | The same hook printed lying and standing        | A held flat bar                                         | 1.1% | 5%   |
| Torsion bar       | How far a lever twists a round bar              | A round bar that is twisted (Coulomb), at its skin      | 0.3% | 3%   |
|                   |                                                 | The load at which its skin yields                       | 0.9% | 5%   |
| Block in a corner | A soft block that slides along floor and walls  | It shortens and bulges evenly (Hooke)                   | 0.1% | 2%   |
| Chocolate bar     | Where it snaps                                  | None for its grooves. A plain bar is in the table below | -    | -    |

The strength of chocolate differs tenfold between sources, from 0.5 to 5 MPa. A real bar may take a fifth of the load, or twice as much.

`cargo run --release --example content_studies -- ../content/examples` compares them, and `cargo run --release --example strength_studies` compares whole studies of plain parts. CI fails when one leaves its band.

### When a part gets warm

A part grows where it is warm, and what keeps it from growing stresses it. So a study of strength may also say what warms or cools the part, in the words of a study of heat: `temperature`, `film`, `radiates`, `starts` and `warmth`, and `seconds` for how long. It is one file. The heat is worked out first, as a study of its own, and what it does to the part is then added to the loads of each mix.

- **At 20 °C a part has no stress of its own**, unless `starts` says how warm it was when it was put together. The study says so.
- **Growth is taken off before the stress is read.** A free bar that is warmed evenly would otherwise show the stress of one between two walls.
- **The grid is laid through what is held flat.** Only nodes can be held. A sliver beyond them could grow freely, and that gave a warm bar between two walls 9% too much stress. So a layer of nodes lies in the largest flat face that is held along each axis, and only the others are moved onto the grid, mostly by less than half a cube. Moving a face makes a thin part thicker or thinner: a board of 1.6 mm that was drawn 9 mm above the ground came out 2.3 mm thick and bent by a third of what it should. A face is not moved past one that faces the other way.
- **A thin part that is held on both sides is a whole number of cubes thick.** A board in a slot has two such faces, and only one of them can lie on the grid by itself. The other was moved by up to half a cube, and a board of 8 mm bent by 28% too much, while the answer said 3%. Now the cubes are made larger until an even number of them fits, or one (`cubes_across`), so the grid that is twice as coarse shows the part as thick too. They never get smaller than there is memory for, and stay less than twice as large, which is proved. Boards of 3 to 11 mm in a vice are 2 to 6% stiffer than a thin beam. Only the thinnest such pair along x, y or z is met, and other held faces are still moved.
- **When it is hot, nobody can say what it still takes.** The strengths in the table are those at room temperature. Above 45 °C for plastics, wood and food, 150 °C for metals, and 300 °C for glass, ceramic and stone the study gives the stress and says "unknown". These limits are our choice.

| Case                                               | Known from                     | Off  | Band |
| -------------------------------------------------- | ------------------------------ | ---- | ---- |
| A bar between two walls, 50 K warmer               | Stiffness times growth         | 0.0% | 1%   |
| How far a warm bar that is pulled moves            | The sum of both                | 0.2% | 1%   |
| A glass pipe, 40 K warmer inside, as a whole study | A thick pipe with a hot inside | 4.6% | 6%   |
| A steel pipe, 100 K warmer inside, on two grids    | The same                       | 3.3% | 5%   |
| A plate that is cold in its middle                 | A free plate                   | 1.3% | 3%   |

## What is proved, and what is compared

| What                                                                                                                                                               | How                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Under and over hold for every number that the true one could be; more load is no better                                                                            | Kani, `core/proofs/src/strength.rs`            |
| Under is never said where a place is crushed, a corner is sharp in a brittle material, or a doubt has no end; the nearest way to give way is the one that is named | Kani, `core/proofs/src/strength.rs`            |
| "It takes its load" needs a bound on the sums, "it does not" needs none; what is too hot is not judged; a study stops asking for better sums                       | The same file                                  |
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
- What keeps its volume, such as rubber or chocolate, is taken as a little softer against being pressed from all sides (a Poisson's ratio of at most 0.45). Shut in on all sides it comes out too soft.
- With `seconds`, the stress is that at the end. On the way there it can have been higher, as in a glass that is filled with hot water.
- A part grows alike in every direction. Wood and fibres do not.
- Nothing has run on a phone yet.
