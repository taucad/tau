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
