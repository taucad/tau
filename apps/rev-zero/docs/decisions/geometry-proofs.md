# Decisions: what is proved about geometry

What every proof about a shape rests on. The proofs: [specs/geometry](../../specs/geometry/README.md).

## D485: A solid is a set of points, and all proofs speak of the same one

A formula, a mesh, an assembly and a grid for a simulation are different ways to write a solid down. Each gets a meaning: which points are material. Claims, exports and simulations are then about one thing, and a fact proved for one can be carried to another.

- There is one folder for this, `specs/geometry`, and one namespace. Work that needs shapes adds a file there and does not copy the definitions.
- Numbers are any that add, multiply and are ordered as usual and have roots. So Lean's own library is enough, and it takes seconds. That the real numbers are such numbers is shown apart, with Mathlib, in `mathlib/`.
- A cut keeps the wall of the hole: a point on the wall belongs to the part. "In A and not in B" is false for it.
- Each kind of claim comes with a true case that is accepted and a false one beside it that is proved false. A check that says yes to everything would pass the first alone.

## D486: A mesh stands for a shape when neither loses material nor air

`Represents M S e` says: whatever is material in one has material of the other within `e`, and whatever is air in one has air of the other within `e`.

The first wording was about surfaces: each within `e` of the other, and the same side beyond that. It lets a hollow pass in which no point is more than `e` from the hollow's own wall: the solid block and the hollow one then have surfaces near each other, and no point is far enough from them to tell. Lean has the case (`skins_not_enough`). The wording above refuses it, needs no notion of a surface, and gives simple facts: two steps add up, a tool that fits with `e` to spare fits, and a gap of `d + e + f` between two shapes leaves `d` between their meshes.

It does not hold for parts joined into one: a gap thinner than what the meshes may be off can close. So an assembly is compared part by part.

## D487: What a setting does is proved from the formula, and a target only on a measure that agrees with the shape

An author says that a setting only places a part, or only colours it. That is a promise. `specs/geometry` has a check for each such promise that reads the formula and searches for nothing, and a theorem that says what passing it means about the points of the part.

- "At most" is meant: a part that ignores a setting passes as "only placed".
- A size worked back from a target is given as a bracket, with proof that the answer is in it, is the only one, and is as near as stated. A formula that goes up and down again is refused, for it can have two answers.
- Units do not find a wrong formula. A plate's weight that forgets its slot has the right units. So a volume that an author writes down is held against the bounds of the shape itself (`agrees`) before anything is worked back from it.

## D488: Turns are four whole numbers, and a mesh is closed when each side meets as many that run the other way

A turn by a sine has to be rounded. A quaternion of whole numbers gives a turn exactly, so a turned shape is again a formula in whole ticks, and the same check takes it. When two parts stand at different angles, each formula is weighed by the other's scale. Without that a true clearance is refused, because the inside of the turned part counts too deep.

The numbers have to be small, since a multiple is written as a sum. With squares that add up to 300 at most, neighbouring angles about one axis are at most 7 degrees apart, and finer ones cost time.

A mesh is closed when every side of a triangle is met by as many sides that run the other way. This lets two bodies touch along an edge, and finds a missing triangle and a flipped one. A mesh that is inside out is closed too, and shows by a volume below zero.

## D489: What needs the real numbers is proved in `mathlib/`, with a check of its own

`specs/geometry` proves everything for any numbers that follow a short list of laws. That the real numbers do, that the shapes are the usual ones there and that volume is the usual volume needs Mathlib. So `apps/rev-zero/mathlib` is a project of its own: it reads the files of `specs/geometry`, and nothing there reads it.

- Mathlib's version is pinned to the one made for our Lean, and its prebuilt files are downloaded. That is about 500 MB, and 8 GB on disk.
- `mathlib/check.sh` checks it, and so does the workflow `rev-zero-reals.yml`, when these files or those of `specs/geometry` change. No check of the app waits for it, and no Mac runs for it.
- The rules are the same: no `sorry`, no axiom beyond Lean's three, and each theorem in the audit.
- It also shows that `Represents` is no weaker than the usual words about surfaces: over the real numbers, two solids that represent one another have surfaces that lie near one another (`represents_skins`). The other way round is false.
- What is proved there about shapes that change: [the decisions on what moves](deep-geometry.md).
