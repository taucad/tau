# Decisions: claims about motion and making

"The lid never touches the box on its whole way." How such a sentence is proved or refused, and the same for a way in and for printing and milling. It builds on [claims about a model](claims.md). What is proved: [specs/geometry](../../specs/geometry/README.md#claims-about-motion-and-making).

All of it is about the closed triangles of the model as its sliders stand (D495). A `.field` model has no such claims yet.

## D525: A motion is proved for every moment of it, not for some

A hinge turns one part about a line from one angle to another. A slide moves it straight. Both are claimed with a gap that is kept on the whole way.

The way is cut into stretches. On a stretch each corner passes among three points, which are worked out in whole numbers. A plane with all of these on one side and the other part on the other keeps the two apart at every moment of the stretch, not only at its ends. From the first pose the rest follows: what is apart at the start and never touches never gets inside (`way_sound`, `hinge_sound`, `slide_sound`).

- **Refused** with a pose on the way and the two points that are too close in it (`hinge_refused`, `slide_refused`). The person reads the angle and the place.
- **A whole turn** is proved as half a turn each way.
- **Seen from either part.** Long triangles that sweep past a thin pin need a stretch for each 0.7°, the pin that sweeps past them one for each 11°. Both are tried, and `hinge_other` says why one is as good as the other. The slowest example took 0.5 s instead of 8.7 s.

Not chosen: looking at many poses, which misses what happens between two of them, and boxes round the swept part, which refuse every hinge with little play.

## D526: The axis is turned upright before anything is rounded

A turn about a slanted line has no small whole numbers. So both parts are first turned until the axis is upright and through the middle, and rounded to ticks of 2⁻¹⁸ mm there. The turn itself is then exact, by a pair of whole numbers for half the angle.

The first turning is done with ordinary numbers and is trusted, like the reading of a model. It moves a corner by less than a tick, and the smallest gap that can be claimed is hundreds of ticks. The last angle is taken a little too large, by less than a hundred-thousandth of a degree, never too small.

## D527: A way in is a way out, straight, and for ever

A part goes in as it comes out. A claim of one part names a direction and a gap. The slide goes on until a plane parts the two for good (`gone_sound`), so nothing depends on how far out counts as out.

For a whole assembly a direction is looked for by itself: along the axes and out of the largest flat sides. A part that comes out is taken away, and the rest is looked at again. What is proved is the order that was found, and the answer names it.

- **It starts a hundredth of a millimetre off the seat**, because parts that rest on each other touch. The sentence that the person reads says so.
- **No straight way** is not the same as no way. A part that has to be turned on its way in, or pressed, is left open and never called impossible. One claimed direction that is blocked is refused, with the place.
- Parts that are joined, or that touch so that the kernel made them one piece, are not two. The claim is left open with that reason.

## D528: A tool reaches a place when it can come straight out of it

The tool is a rod with a holder on it. That it gets to a point without touching anything is the way out of D527, for a mesh of the tool and the whole model. The rod is drawn round its circle, not in it, so it is never too thin. How stiff the tool is, and what it leaves in a corner, is not claimed.

## D529: Thin is where a short line goes through two sides, both nearly square to it

A wall is thinner than `w` when a line shorter than that leaves the material at both ends and meets both sides within 30° of square. Without a limit every edge would be a thin wall. With this one an edge sharper than 60° counts as thin, which it is.

What passes has no such line anywhere (`thick_sound`), and what is refused comes with one (`thin_refused`). It is asked of the whole model or of one part. Where two parts of the model are joined they are one wall.

## D530: What prints without support is said by layers

From every point of an underside above the bed, a step leads down along the skin that is no flatter than the angle allows. So the layer below is there to stand on, all the way down to the bed (`prints_sound`). A flat roof has no such step, nor has the lowest point of something that hangs. That is refused, with a place that has nothing under it (`hangs_refused`).

- The angle is measured from upright, as slicers do, and 45° when none is said. A fifth of a degree is given, because a cone of flat pieces is a little flatter than its formula.
- Asked of one part, the part stands on a bed of its own.
- **Bridges are refused.** A short roof between two walls prints well on most machines, and this rule does not know that.

## D531: These are proofs, and the judgements of the printing and milling pages are not

Designing for a resin printer or a mill (taucad/tau#4357) has quick judgements by rays, for a whole model at once, with colours and advice. They are for finding what to look at. A claim is one sentence that is proved or refused. Neither uses the other, and the words “proved” and “not true” belong to claims alone.

## D532: The search is not trusted, the check answers as Lean does

`moving.rs`, `made.rs` and `doing.rs` look for planes, steps and places with ordinary numbers. `ways.rs` and `making.rs` check what they find, step by step as Lean proves it. Both answer the same 8,900 made-up questions, in `specs/geometry/corpus/doings.trace`, and the build fails when one answer differs. An error was planted in 34 places of the Rust check, and each that changes an answer was noticed.

That the numbers fit in 128 bits is proved in Lean, or the check works in two halves (`wide_sound`). `core/examples/claims_doing.rs` makes a true and a false claim of each kind, and no false one may pass. Among them are the first pin of our scissor lift, over the whole range of its joint, and the drawer of our box.
