# Decisions: claims about a model

"A bolt of 5 mm goes through here, wherever the sliders are." How such a sentence is proved or refused. What is proved about the check: [specs/geometry](../../specs/geometry/README.md#claims-about-a-model-of-the-app).

## D490: A claim is kept, broken or open, and never guessed

A claim names a region (a box, a rod, a tube or a ball) and says one of three things: there is no material in it, there is nothing but material in it, or there is none outside it. Its sizes are written with the names of the model, so `bore + 8` follows the slider.

- **Kept** means proved for every point, and for every position of all sliders when that is asked. Not for a grid of points or a few positions.
- **Broken** comes with a point and a position where it is false. That is proved too.
- **Open** is all the rest, and is shown as open. It never counts as a pass.
- Skins may touch. A shaft of 20 mm goes through a bore of 20 mm. Whoever wants play claims a larger shaft.
- A region that might hold nothing at some position is refused, because everything is true of nothing.

It is about the formula of a `.field` file, not about its triangles. How far those are off is a claim of its own (`Represents`), and is not checked yet.

## D491: Bounds in whole numbers, and no trust in a sine

The check works out between which two numbers the formula lies over a whole box, in whole parts of 2⁻³² mm, always rounded outwards. No step rests on a machine's rounding, so a phone and a server give the same answer.

Sines and powers of e are sums of a few terms with a proved remainder. Angles and logarithms are guessed, and the guess is checked with the sine or the power it must give back. What may have no value, such as a quotient by something that can be zero, gives no bounds, and then nothing is said.

## D492: Equal parts cancel before bounds are taken

`bore / 2 - bore / 2` is zero, but bounds of the two halves do not know that. Most claims that matter touch in that way: a wall that ends where the bore begins. So both formulas are taken apart into sums under least and greatest, and what is equal cancels. A root of squares is no less than each of its sides, which is said aloud where it helps. Lean proves that none of this changes a value.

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
