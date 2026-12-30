# Decisions: what moves when a setting does

What is proved in ordinary space about shapes that change, with Mathlib. The proofs: [mathlib](../../mathlib). What the rest stands on: [the decisions on geometry](geometry-proofs.md).

## D505: The rate of a volume is the speed of its skin, and that is proved, not assumed

Turn a setting a little. The volume grows by as much as the skin moves outward, added up over the skin (`volume_rate`). With a density in it the same holds of a mass, and with a density times a place of a balance point (`amount_rate`). So a kernel may work out the rate of a volume from its faces alone, without building the shape twice.

Mathlib has no rule for the area of a curved face, so that came first (`area_formula`, `face_measure`, `face_integral`): the area is what small flat pieces add up to, each stretched by the slope of the face.

- A case with a known answer: a ball's volume grows as fast as its skin is large, so a sphere has an area of 4πr² (`sphere_area`).
- The rate of an area is not proved, and no kernel here gives one.

## D506: That a slope does not vanish is said without a slope

A model has sharp edges, and there a formula has no slope. So `Climbs` asks for something else: near the point there is a direction in which the formula rises by at least some amount for each step. On a smooth face that is the slope. At the edge of a box it holds as well.

It fails where two faces of two parts lie exactly in one another, at the tip of a cone where a hollow is about to open, and where a part is about to break in two. Those are the places where a shape does change.

## D507: While the slope never vanishes on the skin, the shape keeps its structure

If at every value of the sliders each point of the skin has such a direction, all the shapes are alike: space can be bent, without a tear, so that the one becomes the other (`structure_stays`, and `formula_structure` for the formulas of the checker). So no hole opens or closes, and there are as many pieces and as many hollows as before (`Alike.pieces`).

- The condition is needed. A ball whose hollow opens in the middle is not alike before and after, and the condition fails there, at the one point where it opens (`hollow_opens`).
- No check finds the directions yet. A checker has to give one for each piece of the skin, over a box of sliders. For parts made of boxes with flat faces `features_sound` does without.
- What is proved is that the one shape can be bent into the other. That names of faces stay with their faces is a promise of the kernel and not in it.

## D508: What the checker adds up over the triangles is a true volume

`Mesh.volume6` adds up a determinant for each triangle. Take from every point of space the ray that leads straight away from some point, and count how often it leaves the mesh less how often it enters. Added up over all of space that is a sixth of `Mesh.volume6` (`winds_share`), of any mesh. For a closed one it is the same from everywhere (`winds_volume`).

So a mesh that goes round a place twice counts it twice, and one inside out counts below zero.

## D509: A closed mesh has an inside and an outside

Every point has a side, and one ray tells which (`solid_counts`). It does not matter which ray (`winds_any`, in `specs/geometry/Air.lean`). The skin of the solid is nowhere but on the triangles (`mesh_skin`), and a half of space without a triangle in it is air (`far_air`).

The volume of the solid is then what the checker adds up (`mesh_volume`), if two things hold:

- No triangle names one place twice. From such a triangle no ray is fair.
- No place is gone round twice, or inside out. A mesh whose triangles are all named twice is closed, and adds up to twice its volume (`twice_refused`). For a mesh without a dent `Mesh.bulges` checks this in whole ticks, and `bulges_volume` has nothing left to assume. For one with dents no check does it yet: it would have to look at one point of each region that the triangles make.
