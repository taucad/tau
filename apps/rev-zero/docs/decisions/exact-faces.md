# Decisions: triangles and exact faces

A Replicad model has exact faces: this one is a cylinder of 10 mm. What is shown, printed and checked are flat triangles made for them. How far apart the two are, as a number that is proved. What Lean says about it: [specs/geometry](../../specs/geometry/README.md).

## D515: How far triangles are from an exact face is worked out and proved, never taken from OpenCascade

OpenCascade is asked to keep triangles within a distance, and does not always. With what the app asks for:

| Example        | Asked for | Proved: at most | Kind of face       |
| -------------- | --------- | --------------- | ------------------ |
| turbofan       | 0.51 mm   | 2.03 mm         | Cones              |
| standing-fan   | 0.19 mm   | 0.58 mm         | Torus              |
| pot-plant      | 0.026 mm  | 0.142 mm        | Torus              |
| drinking-glass | 0.030 mm  | 0.093 mm        | Torus, at the foot |
| grab-handle    | 0.026 mm  | 0.048 mm        | Torus              |
| v8-engine      | 0.13 mm   | 0.09 mm         | All as asked       |

So a claim about an exact face rests on this number and on no promise of the kernel. For one triangle the statement is: every point of it has a point of the face within so many ticks of 2⁻¹⁸ mm. It is about whole triangles and not about samples.

The largest distance that some place on a triangle surely has is proved in the same way, so a number that is too small is refused, and not only never found. Over the examples the two were compared 75 times, for each kind of face in each model. They differ by less than 1% in 68 of them, and by 7% at most. A place further than 170 mm from the middle of its face is not looked at yet, so nothing refuses a number there.

## D516: Five kinds of faces, and free-form ones are "not known"

A plane, a cylinder, a cone, a ball and a torus have a check. A part with one free-form face has no number at all, and the answer says why. Nothing is guessed from samples in its place. The rule that puts the triangles of a model together is proved with Kani (`core/src/protocol/faces.rs`).

- A cone goes on beyond its tip, and a tube wider than its ring goes through the axis. OpenCascade has both, and a drinking glass uses the second.
- Free-form faces need a check of splines. That is a package of its own.

## D517: Whoever finds the number is not trusted

`core/src/faces/find.rs` searches with ordinary numbers for a direction in which all three corners lie. `near.rs` checks what it found, in whole numbers and with no root. Lean proves that check (`near_sound`, `far_sound`), for every triangle, every place and every turn of a face, and also that no sum in it is longer than 128 bits.

The check is written twice, in Lean and in Rust. Both answer the same 27,000 questions, at the edge of what is true and one tick beyond it, and the build fails when one answer differs. 204 single changes to the Rust check were tried: the questions noticed all but 13, and those alter no answer that matters, such as whether a direction of no length may be used where nothing is far.

It takes 0.1 to 60 ms for most models on one core of a server, and 0.3 s for the slowest. The time on a phone is still to be measured.

## D518: Rounding is added, by hand

An exact face arrives in millimetres and is rounded to whole ticks, seen from the middle of its triangles so that the numbers stay small. That moves a corner and a face by less than 8 ticks together, which is 0.00003 mm, and that much is added to every number. This sum is ours and not Lean's. What is trusted as well: that OpenCascade says truly which face a triangle is on, and what size that face has.

## D519: Not yet a claim about the part

A triangle near an endless cylinder says nothing about where the face stops, or about a hole. D520 follows the faces to their edges, and D521 says what that gives for the volume. D522 says what it gives for a wall or a room.

## D520: A face is followed to its edges, and any form of edge has a number

Where a face stops, the straight sides of its triangles stand in for an exact edge: a line, a part of a circle, an ellipse or a spline. OpenCascade gives all of these control points, and a piece of a curve never leaves the space between its own. So the check only asks that every control point is near its place on the side, and that these places never go back. Lean proves that the whole edge is then as near, at every moment along it (`side_near` in `Edges.lean`).

- One check does for every form, so an edge of a free-form face has a number too. Its inside has none yet.
- Each edge is read in two halves. For a circle the number is then what the circle is really off, and no more.
- A side that two triangles of a face share lies inside it. Any other has to follow an edge, or the face is open.
- Of 26 single changes to the Rust check of edges the questions noticed all but two, and those two alter no answer.
- What OpenCascade itself leaves open about where an edge is, its tolerance, is added. That is mostly nothing. In the card holder it is 0.1 mm, more than ten times what its faces are off.
- On a round face the number counts only when twice of it fits in the radius. Otherwise the far side of a thin pipe might be meant. A tube wider than its ring has no such radius here, so it is "not known": this leaves out ten faces in all the examples.

In the 55 example files that make a solid every other face without free-form edges or insides has a number. In 50 of them the edges are no further off than the faces.

## D521: The volume of an exact part lies between two proved numbers

OpenCascade gives one number for a volume, and it can be 0.1% off or more without saying so. The mesh gives a sum that is exact for the mesh. The two solids differ only where a triangle is near, and the space near a triangle is at most its area on both sides, a strip along its three sides, and its corners. Lean proves that with Mathlib (`exact_volume` in `mathlib/RealMoved.lean`), and `core/src/faces/around.rs` checks the sum.

- 637 parts of the examples have such a pair of numbers. Half of them are within 1.1% either way, and nine in ten within 4.3%. For thin parts it can be much more, because triangles 1 mm off say little about a sheet of 2 mm.
- A finer mesh brings the numbers together: with an eighth of the distance half are within 0.08%, with a 64th within 0.02%. So whoever needs a close number asks for a finer mesh.
- For all 637, the volume of both finer meshes lies between the numbers of the coarse one.
- A triangle that rounding made into a line goes round nothing and is left out. Its distance is lent to the triangles beside it.
- Of 35 single changes to the Rust check the questions noticed all but three, and those alter no answer.

What is assumed: the exact skin is that of the mesh, moved by no more than the proved numbers (D518, D520). The mesh is closed, which is checked where it is used, and it goes round no place twice. The last is proved for meshes without a dent only.

## D522: A claim about the triangles is told of the exact part too, with the border it needs

A claim that a person reads is about triangles (D495). Where a model was made from exact faces, the answer now also says what is proved of the exact part: “The same is proved of its exact shape, but for the outer 0.004 mm of that place.”

- **How it is proved.** Each triangle keeps its own number from the region: what the exact skin may be off there. Then the exact solid is full, or free, wherever the mesh is (`fills_sound`, and `wall_fills_sound` for the wall round a hole). When all corners are within a region, the exact solid reaches no further than the largest number beyond it (`all_within`).
- **Why there is a border.** Most walls that matter end at a face. There the exact skin may lie a little to this side or that, so the region gives way by just as much. The answer names that width. It is never more than 0.25 mm, because half of a thin wall would then be left out.
- **How it gets narrow.** With a border wider than 0.01 mm, or a volume that is not surely in the range or out of it, the model is meshed again with an eighth of the distance, and once more with a 64th. It stops when that hardly helps, or when the next mesh would be too large.
- **A volume** is told as the two numbers of D521.
- **Free-form faces** have no number, so of such a part nothing is told but that. Of 53 example files that make a solid 31 have one.
- **The answer to the claim stays that of the triangles**, because those are what is shown and printed. A shaft of 19.98 mm does not go through the triangles of a bore of 20 mm, and does go through the bore. Then both are said. That is only done with a border of 0.01 mm or less, so that a claim which is false by more cannot hide in it.

In the 19 examples where every face has a number, all 1,831 balls of material and of air that were made up for this are proved for the exact part, most with a border of 0.0001 mm. It takes up to a few seconds more on one core of a server. Models with more than 200,000 triangles are left out, because joining their parts once more takes minutes.

What is assumed is what D518, D520 and D521 say. The check is written in Rust (`shows_exactly`) and in Lean, and both answer the same questions in `corpus/triangles.trace`. Of 18 single changes to it the questions noticed all but two, and those alter no answer that matters.
