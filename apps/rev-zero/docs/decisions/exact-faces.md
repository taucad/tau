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

The check is written twice, in Lean and in Rust. Both answer the same 20,000 questions, at the edge of what is true and one tick beyond it, and the build fails when one answer differs. 204 single changes to the Rust check were tried: the questions noticed all but 13, and those alter no answer that matters, such as whether a direction of no length may be used where nothing is far.

It takes 0.1 to 60 ms for most models on one core of a server, and 0.3 s for the slowest. The time on a phone is still to be measured.

## D518: Rounding is added, by hand

An exact face arrives in millimetres and is rounded to whole ticks, seen from the middle of its triangles so that the numbers stay small. That moves a corner and a face by less than 8 ticks together, which is 0.00003 mm, and that much is added to every number. This sum is ours and not Lean's. What is trusted as well: that OpenCascade says truly which face a triangle is on, and what size that face has.

## D519: Not yet a claim about the part

A triangle near an endless cylinder says nothing about where the face stops, or about a hole. "This wall is there" and "the volume lies between" for the exact part need that the triangles cover the faces, edge by edge. That comes next, and joins the claims that a person reads.
