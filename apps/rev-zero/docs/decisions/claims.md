# Decisions: claims about a model

"A bolt of 5 mm goes through here, wherever the sliders are." How such a sentence is proved or refused. What is proved about the check: [specs/geometry](../../specs/geometry/README.md#claims-about-a-model-of-the-app).

## D490: A claim is kept, broken or open, and never guessed

A claim names a region (a box, a rod, a tube or a ball) and says one of three things: there is no material in it, there is nothing but material in it, or there is none outside it. Its sizes are written with the names of the model, so `bore + 8` follows the slider.

- **Kept** means proved for every point, and for every position of all sliders when that is asked. Not for a grid of points or a few positions.
- **Broken** comes with a point and a position where it is false. That is proved too.
- **Open** is all the rest, and is shown as open. It never counts as a pass.
- Skins may touch. A shaft of 20 mm goes through a bore of 20 mm. Whoever wants play claims a larger shaft.
- A region that might hold nothing at some position is refused, because everything is true of nothing.

For a `.field` file it is about the formula, not about its triangles. How far those are off is a claim of its own (D501). For every other model it is about the triangles (D495).

## D491: Bounds in whole numbers, and no trust in a sine

The check works out between which two numbers the formula lies over a whole box, in whole parts of 2⁻³² mm, always rounded outwards. No step rests on a machine's rounding, so a phone and a server give the same answer.

Sines and powers of e are sums of a few terms with a proved remainder. Angles and logarithms are guessed, and the guess is checked with the sine or the power it must give back. What may have no value, such as a quotient by something that can be zero, gives no bounds, and then nothing is said.

## D492: Equal parts cancel before bounds are taken

`bore / 2 - bore / 2` is zero, but bounds of the two halves do not know that. Most claims that matter touch in that way: a wall that ends where the bore begins. So both formulas are taken apart into sums under least and greatest, and what is equal cancels. What is doubled and halved again is as it was, because a size is mostly said as a diameter and a formula mostly has the radius. A root of squares is no less than each of its sides, which is said aloud where it helps. Lean proves that none of this changes a value.

Two shapes that only touch are not settled when the touching is hidden in a product of two sliders, or where two curves touch at a point. Such a claim stays open. A hundredth of play mostly settles it.

## D493: Whoever finds the proof is not trusted

First some 2,000 points are tried and the worst are followed uphill. A place found in this way is looked at again with exact bounds. Then space is cut in halves until every piece is settled. How it is cut is decided with ordinary numbers and one look ahead, and Lean proves that any way of cutting that ends is a proof.

It stops after a fixed amount of work, not after a time, so that every device gives the same answer. On one core of a server most claims take 1 to 10 ms, for any position of up to five sliders. The slowest of the examples takes 0.8 s, and giving up takes 5 s. The time on a phone is still to be measured.

## D494: The check in the app is Rust, and Lean answers the same questions

Lean proves the definitions, and the app runs `core/src/claims/`, which follows them step by step. The two are tied in three ways.

- Thousands of made-up questions about made-up formulas are answered by both, in `specs/geometry/corpus`. The build fails when one answer differs.
- Kani proves that sums, whole parts and comparisons hold every result in 64 bits, and that no product or quotient on the way is too long.
- `core/examples/claims.rs` makes a true and a false claim, a tenth of a millimetre on either side, with each step that a formula can have. Every false one has to be refused.

The formula itself is read from the file by the same code that builds the model. That reading is trusted.

## D495: Any other model is checked by its triangles, as its sliders stand

A model of another kernel has no formula to look at, so the claim is about the closed mesh that the kernel made. That is what is shown, printed and exported. It holds for the position the sliders have now. Asked for every position, the answer is open.

The check needs no float. Corners are whole parts of 2⁻¹⁸ mm, and a plane that keeps a triangle out of a region is found by the search and tried by the check. When no triangle enters the region, one ray settles for all of it whether it is material or air. For the wall round a hole, which has a dent, a ring of points does.

- **A gap is never overlooked.** An open mesh, or one with a triangle the wrong way round, has no inside. The claim is refused with that reason.
- **Skins may touch**, up to 4 of those parts (0.00002 mm), because a kernel's own corners are rounded.
- **Eight metres** is the farthest a corner may be from the middle. Up to there 128 bits are proved to be enough.
- **A round hole is narrower than its size.** Its flat pieces lie between corners on the circle, so a bore of 20 mm with 96 pieces lets a rod of 19.98 mm through and not one of 20 mm. That is true of what is printed, so it is reported as it is. The assistant is told to claim a little play.

Not chosen: checking on a grid of points, which misses what is thinner than the grid, and asking each kernel for its own shape, which would mean one proof per kernel.

## D496: Where no ray is fair, the points beside it decide

A ray through a corner or along a side counts wrongly, so `Mesh.solid` counts only fair rays. A point in the plane of a face, or in line with a side, can have none to look along. It belongs to the solid when there are points right beside it, on every scale, that do. So the solid includes its skin, and triangles of no width, which kernels do make, change nothing.

## D497: The assistant proves what it says, with a tool

`check_claims` takes up to eight claims, each a short sentence and a region. It is a tool that reads, so every agent that works on a model has it. The assistant is told to use it before it says that something fits or holds, because a picture cannot show that and a model may believe it anyway.

`claims_asked` in the core reads the input. A claim that lacks a number or a word is refused with what is missing, and then none of them is checked: proving something else than what was meant would be worse than no proof.

Not chosen: free text or a formula as a claim, which nobody could read back to the person, and claims that the app thinks up by itself, which would be about what is easy to prove.

## D498: The person reads what was looked at, not only what it was called

In the list of the assistant's work the step says what came of it: “Proved 3 claims about the model”, “Found a claim that is not true” or “Could not decide every claim”. Under it, open without a tap, stands each claim: _proved_, _not true_ or _not decided_.

- The name of a claim is the assistant's own and proves nothing. Beside it always stands the region with its place and its size, in numbers and not in names of the model.
- What is not true comes with the place where it is false, and with the values of the sliders when it was about all of them.
- The whole is called proved only when there is a claim and each one is proved. One that is open or false is never told as a pass, which Kani proves (`nothing_open_or_false_is_told_as_proved`).

Showing the place on the model itself is not built yet.

## D499: The gap between two parts is measured between their triangles

“The pin has 0.2 mm of play in its hole.” The claim names two parts, as the measurements name them, and a gap. It is proved for every point of both, so it also says that they are two pieces and that neither is in the other.

- **How it is proved.** A plane between two groups of triangles keeps all of them apart at once. Where the parts are close, it goes on down to single pairs. Then one ray from each connected piece of the skin tells that it is not inside the other part. That this is enough is `gap_sound`.
- **How it is refused.** With the two closest points of the skins, so the answer says how much gap there is and where. When one part is inside the other, with a point that is in both.
- **A part goes with what is joined to it.** Parts that a kernel has made one piece have no gap between them. The claim is then left open with that reason, and the assistant learns that its hinge will not turn. A hollow goes with the piece it is in.
- The gap may be 8 ticks (0.00003 mm) smaller than was said, because a kernel's corners are rounded. The smallest gap that can be claimed is 0.001 mm.
- It is about the parts as they stand. A hinge that is turned further is another claim.

Every pair of parts in the app's examples is decided, mostly in less than 50 ms on one core of a server, the slowest in 0.7 s.

Not chosen: cutting space into boxes, of which each holds one of the parts at most. It is easier to prove, and between slanted or round walls it needs tens of thousands of boxes. Not chosen either: the least distance as a number that the app works out and shows, because then the person would have to know which gap is enough.

## D500: A volume is claimed as a range, and is exact

“It needs no more than 20 cm³ of plastic.” The volume of a closed mesh is added up in whole ticks, without rounding, and compared with a least and a most. Lean proves that it comes to the same from wherever it is added up (`weighs_sound`), which is not so for an open mesh.

- It is the volume of the triangles. A round part made of flat pieces has a little less than its formula gives.
- What two parts of an assembly share would be counted twice. When parts are in the same place, or that was not checked, the claim is left open.
- Not proved: that this sum is the measure of the set of points that the mesh stands for. That needs integrals, so Mathlib.
- For a `.field` model it is about its triangles too, as its sliders stand.

## D501: The triangles of a formula are claimed to be the shape itself

“What is printed is the shape that was meant, to 0.2 mm.” A `.field` model is a formula, and what is shown, printed and exported is a mesh that was made from it. The claim says how far the two may be apart: whatever is material in the one has material of the other within that distance, and the same for air (`Represents`). So no wall, hole or gap is lost or made up. Lean proves that what passes is so at every point (`match_sound`), whoever made the evidence.

- Space is cut into cells. In most of them no triangle comes near and the formula has one sign, so all that is left is that both say the same.
- Where the skin passes, the triangles in a cell lie between two planes, and the formula changes its sign between them. Both sides are then settled at once. Without this every cell along the skin would have to be smaller than the distance.
- Where neither works, as at a sharp edge, four places within the distance do: material and air of each.
- One ray tells which side a part of a cell is on. It is handed on from cell to cell through places that two cells share, so few rays are needed.
- False means a place where the other one has nothing of the kind within the distance (`match_refused`). The search looks there first, because a false claim is worth more than a slow answer.
- It holds as the sliders stand. Asked for every position, the answer is open, because every position has its own mesh.

With what is claimed about the formula, it says something about the print: a gap that the formula has everywhere is there between the triangles, less twice this distance (`Represents.apart`).

Not chosen: measuring at the corners of the mesh, which says nothing about a wall that the mesh lacks, and trusting the size of the grid that the mesh was made with, because a formula can have a wall that is thinner than that.

## D502: A model with fine detail is claimed one box at a time

A gyroid of 40 mm has so much skin that all of it does not fit in the time a person waits. `true_shape` takes an optional box, and the claim is then about the points in that box (`match_in`). The sentence that the person reads names the box, so a proof about a corner is never read as one about the whole. A false claim is mostly found quickly in all of it, because one place is enough.

## D503: How steep a formula is, is proved too

To see that a formula changes its sign between two planes, its bounds have to follow it as it rises. So every step of a formula carries a slope beside its two bounds: how much it changes along each axis, and what is left over (`F.slope_holds`). A step without a slope of its own, such as a jump, passes its plain bounds on, which is slower and as true. Everything is in whole numbers that are proved to fit in 128 bits (`mix_fits`, `across_fits`).

## D504: That the real numbers fit is shown, not taken for granted

The proofs hold for any numbers that follow a short list of laws about roots, sines, angles, powers of e and logarithms (`Curves`). `mathlib/RealCurves.lean` shows that the real numbers follow all of them, down to how far the start of a series may be off. So “proved” means at every real point and at every real position of the sliders (`kept_real`, `match_real`, `gap_real`). It is checked apart from the app, as D489 says.

`RealRoots.lean` is a file of its own because `Quantity` and `Curves` both call their formulas `F`, and no file can take in both.

## D557: A claim about a region reads the faces that reach it, and one count

"There is a wall of 4 mm round this hole" is about one place. What is changed at the other end of the part cannot make it false, so it need not be checked again. `Engine::name_claims` gives each claim a name of 16 bytes for what it reads. An answer that was found under a name is true of every model that gives the claim the same name.

| Claim                               | Its name is made of                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Free or full: a box, a rod, a ball  | The region, the triangles that reach it, a point in it, and how often the skin goes round that point    |
| Free or full: the wall round a hole | The same. The point is the first of a ring round the hole. What lies in the hole is not read            |
| Nothing outside a region            | The region, and the triangles that are not within it. For a tube also what a claim about its hole reads |
| A volume in a range                 | The volume and the range                                                                                |
| A gap between two parts             | All triangles of both parts, where they stand, and the gap                                              |
| Any claim about a `.field` model    | The whole formula in its steps, the region and the sliders. Not its text, its names or its remarks      |
| Its volume, or that it is the shape | The same, and the grid that its triangles are made on                                                   |
| What moves, or how it is made       | All triangles of the parts it is about, and the numbers. For putting together also the parts' names     |
| One that cannot be checked          | The reason                                                                                              |

The version of the core is in every name, so an answer never outlives the code that found it.

The proof is `reads_sound` and `reads_wall` in [specs/geometry](../../specs/geometry/README.md#what-a-claim-reads). Lay one mesh on the other turned inside out: what they share cancels, what is left is closed again, and none of it is in the region. There one ray speaks for every point.

## D558: How often, and not only whether the point is inside

It was planned to read only whether one point of the region is inside. That is not enough. A point can be in two bodies at once, and then the same wall ends in material and not in air. `inside_is_not_enough` is such a pair of models. So the count is read.

## D559: The name may be too careful, and never too lax

Triangles are left out only when a plane shows that they do not reach the region. A plane that was not found leaves one more in. Then the name can change without need, and the claim is checked once more.

This happens: when a hole in a flat face is made wider, the kernel cuts that face into other triangles, and some of those may reach a region whose faces look the same as before. A claim that was kept is seldom touched by it, because mostly no triangle at all reaches its region.

`core/examples/claims_stand.rs` counts it. Of ten claims about a plate with two holes, a wider hole at the other end leaves eight in force, and going back needs no check. The two that are due are the volume and the gap, which read whole parts.

## D560: A name costs a reading of the model

For a mesh of 250,000 triangles it takes about 0.1 s on a server to read and join the triangles, once for all claims that are named together. After that a name costs between nothing and half of the check. So names spare the slow checks and keep answers in force, and for one quick claim there is little gained. Whoever knows that the model did not change at all should not ask for names.

Not done yet: a gap that reads only what is near the other part, and a pair that keeps its name when both are moved together.
