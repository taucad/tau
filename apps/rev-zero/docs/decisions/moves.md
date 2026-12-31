# Decisions: how a slider moves a surface

What `core/replicad/src/moves.rs` says about a Replicad model: for each corner of each triangle, how fast the surface goes outwards when a value grows, and from where to where that holds.

## D535: The speed of a surface is read from the exact surfaces of nearby builds, not from a trace of the script

Tau has rates of volume and balance from a trace: it follows a parameter through each operation and needs a rule for each. That gives 102 of about 320 numbers of the examples, and thousands of lines of TypeScript. Rev0 builds on the device, natively, and remembers every step that a value does not touch. So it builds the model twice more on each side of the value, a little and twice a little, and asks the exact surface of each build how far it went at every corner of a triangle.

- It needs no rule for any operation. Fillets, lofts and cuts have rates as well, wherever the faces stay the same.
- Two builds leave out what bends with the square, so the rate is as good as the surface: `specs/geometry/Moves.lean` proves how far it can be off.
- It costs about six builds a side, and up to ten where the first steps are too long. A trace costs one.
- On a surface without a formula, the nearest place is looked for from places spread over the face once. OpenCascade's own search starts again for every point: ten minutes and more for a lampshade that now takes one.
- It is measured. It is an estimate for whoever looks for a better shape, and no claim is ever proved with it.

## D536: Each side of a value answers for itself, and a side without a rate says why

A size often stands exactly where the shape changes its kind: the tubes of a brick end flush with its ceiling. The model as it stands then has other faces than its neighbours on one side or on both. So the two builds of a side are held against each other, and each triangle looks for its face in them by where it lies and which way it faces.

There is no rate, with a reason, when the faces differ between the two builds, the model does not build, the slider ends, the part jumps, the value counts something, or the surface and the volume disagree. A slider that moves nothing has a rate, and it is 0 as far as that was seen.

Which answer follows from what was seen is a rule of its own, `moves_rules.rs`, and is proved with Kani: a rate is only given after two builds that kept their faces and moved evenly, and its range never goes past a build that did not.

The range is measured at a few places on the way out. Between two of them the faces could be others and come back, and nobody would know.

## D537: Every answer is held against the volume

What the surface sweeps has to be what the solid gains. OpenCascade measures the volume of the same builds from the exact solids, and a side where the two are more than a hundredth apart has no rate. This catches what no look at single faces can: a triangle that lies half on a face that moves and half on one that does not, or a face that was taken for another. That the two are the same for a true answer is rule 3 of the charter of the provable kernels.

The area of a triangle is counted as seen along the surface's own directions. On a tight round, long triangles stand askew: with triangles as the app draws them, the own areas of those on one rounded rim of an example add up to 7% too much.

## D538: A count is told from a size by what happens at the next whole number, and that can miss

A script may count with a value, such as the holes of a plate, and still build at 5.01. A rate would be true and useless. A whole number is taken for a count when the model changes right beside it on one side only and then keeps its faces almost until the next whole number and no further. A script that also uses its count as a size, or makes something that overlaps in between, is not caught. Then the short range is the only sign.

## D539: The analyses read these speeds as they are, and a round needs fine cubes

`surface_moves` in `core/src/replicad.rs` gives the speeds of a Replicad model to `work_rate` (D403), with each reason in words. So one answer tells what every slider of the model does to how far the part gives way. `cargo run --release --features replicad --example sizes`, in `core`, holds that against the same part built and solved at two other sizes: a plate with a rib of 4.4 mm and a round of 4 mm where they meet.

| For each mm       | Cubes   | One answer | Two solves | Off   |
| ----------------- | ------- | ---------- | ---------- | ----- |
| The rib           | 0.5 mm  | -0.0816 mJ | -0.0831 mJ | -1.8% |
| The round, 4 mm   | 0.5 mm  | -0.0066 mJ | -0.0067 mJ | -2.0% |
| A round of 1.5 mm | 0.75 mm | -0.0033 mJ | -0.0054 mJ | -39%  |
| The same          | 0.5 mm  | -0.0045 mJ | -0.0054 mJ | -16%  |
| The same          | 0.4 mm  | -0.0051 mJ | -0.0054 mJ | -6%   |

A round of few cubes hides the stress that gathers in it, so its rate comes out too small. The speeds are right there as well: they agree with the volume.

A face that is loaded may not grow with the size either, even where it does not move along its own direction. The same 100 N on an end that got wider gave 4% instead of 2%, and nothing refuses that yet.
