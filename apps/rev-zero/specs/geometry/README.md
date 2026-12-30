# What a shape is, and what is proved about it

One base for all that Rev0 proves about geometry. A solid is a set of points. A formula, a mesh or an assembly has a meaning as such a set, and what is claimed, checked or simulated is claimed about the set. Why it is done this way: [the decisions](../../docs/decisions/geometry-proofs.md). Where it is going: the charter of the provable kernels in taucad/tau-brain.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the files, each after those it imports, and the axioms a theorem may rest on. Lean's own library is all they use. A new file is added there, stays in the namespace `Geo`, and ends with one `#print axioms` line for each theorem.

## What a person has to read

A proof is worth as much as the definitions it speaks of. These are the ones to read; the rest is checked by Lean.

| Definition                                               | Says                                                                                                                 |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Number`                                                 | What is assumed of numbers: they add, multiply and are ordered as usual, and roots exist. The real numbers are such  |
| `E.eval`, `E.solid`, `E.space`                           | What a formula is worth at a point, and which points are material: those where it is not above zero                  |
| `slab`, `disc`, `ball`, `join`, `cut`                    | The shapes. `slab_means`, `cut_means` and their like prove that each is what its name says                           |
| `Claim.means`                                            | What each claim says about points: solid, empty, inside, clear, grows, shrinks, ignores                              |
| `Represents M S e`                                       | What is material in one has material of the other within `e`, and what is air in one has air of the other within `e` |
| `Apart d S T`                                            | No point of the one is nearer than `d` to a point of the other                                                       |
| `Content`                                                | What is asked of a way to measure volume                                                                             |
| `F.typ`, `Units`                                         | What a number measures: length, mass, time, angle. `F.typ` says none where unlike things are added                   |
| `Part.solid`, `Step.go`                                  | A shape, and the steps that put it somewhere: shift, turn, grow                                                      |
| `OnlyLooks`, `OnlyPlaces`, `OnlyResizes`, `SameFeatures` | What a setting may change about a part                                                                               |
| `Target.Answered`, `Roomy`, `Narrowed`                   | What a target worked back promises, and what a range that depends on others is                                       |
| `Turn`, `E.turned`                                       | A turn by four whole numbers, and the turned shape as a formula                                                      |
| `Mesh.closed`, `Mesh.volume6`, `Mesh.solid`              | When a mesh is closed, six times its volume, and the points it stands for                                            |
| `Fits`, `Together`                                       | An assembly: parts that keep a distance, and all of them as one set                                                  |

## What holds

| Theorem                                                          | In plain words                                                                                                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claim_sound`                                                    | If the check says yes, the claim is true at every point and every slider position, whoever made the evidence                                                            |
| `under_claim`                                                    | The same at every setting that obeys the rules a model states                                                                                                           |
| `false_refused`                                                  | No evidence gets a false claim through                                                                                                                                  |
| `refuted_claim`, `refuted_clear`, `refuted_*`                    | A counterexample is one, for certain                                                                                                                                    |
| `volume_sound`                                                   | The two numbers enclose the volume                                                                                                                                      |
| `gentle_sound`, `rises_sound`, `spare_sound`                     | How fast a formula can change, what a slider does to a shape, and how far a slider can go on the strength of the spare room                                             |
| `Represents.trans`                                               | From shape to surface and from surface to triangles: what each may be off adds up                                                                                       |
| `Represents.ball`, `Represents.room_for`                         | Where a tool a little larger fits, or is all in material, in the one, the tool does in the other                                                                        |
| `Represents.apart`                                               | A gap between two shapes is there between their meshes, less what each may be off                                                                                       |
| `solid_carries`, `empty_carries`, `clear_carries`                | A claim proved about a formula, read as a fact about its mesh                                                                                                           |
| `homogeneous`, `truth_ignores_units`                             | A formula whose units go together scales as they say, so no claim depends on the unit it is shown in                                                                    |
| `looks_sound`, `places_sound`, `resizes_sound`, `features_sound` | What is read off a formula about a setting is so: it only looks, places or resizes, or the faces keep their order                                                       |
| `target_sound`, `never_sound`                                    | A size worked back from a target is there, is the only one and is as near as stated; or the target is out of reach                                                      |
| `roomy_sound`, `narrowed_sound`, `stuck_sound`                   | Something is always left of a range that depends on others, and how much; or a setting where nothing is                                                                 |
| `agrees_sound`, `shape_answer`                                   | An author's formula for a volume is within a stated amount of the shape's own, and a volume worked back from the shape alone                                            |
| `apart_placed`, `ride_under`                                     | A wall proved on a part's own drawing holds in every pose; a setting that carries everything is checked at one value                                                    |
| `turned_means`, `clearTurned_sound`                              | A turned shape is what it says, and two parts at different angles keep the distance that was checked                                                                    |
| `closed_cancels`, `volume_anywhere`                              | On a closed mesh what the sides add up to cancels, so its volume is the same from wherever it is added up                                                               |
| `solid_at`                                                       | One ray counted in whole ticks shows that a point is material                                                                                                           |
| `winds_any`, `winds_all`                                         | On a closed mesh every fair ray from a point counts the same, and where no triangle enters a region without dents, one ray speaks for all of it                         |
| `air`, `full`                                                    | One ray shows that such a region holds nothing, or is all material                                                                                                      |
| `fits_carries`, `together_represents`                            | What fits as shapes fits as meshes, less twice what each may be off. With more than four times that between the parts, the meshes together stand for the parts together |
| `two_builds`, `two_builds_near`, `jump_shows`                    | Two builds beside a value give the rate of what moves evenly and bends with the square, and of anything else to twelve times what is left over; a jump shows            |

## What holds in ordinary space

These need the real numbers, areas and volumes, so they are in [mathlib](../../mathlib), about the same definitions. Why they are put this way: [the decisions](../../docs/decisions/deep-geometry.md).

| Theorem                             | In plain words                                                                                                                                  | What rests on it                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `real_measure`                      | Mathlib's volume is a volume as `Content` asks                                                                                                  | `volume_sound`                                                                    |
| `formula_rate`, `volume_rate`       | Turning a slider, a volume changes as fast as its skin moves, added up over the skin                                                            | Rates of a volume that a kernel works out from the faces                          |
| `amount_rate`                       | The same of a mass, or of anything with a density                                                                                               | Rates of a mass and of a balance point                                            |
| `area_formula`, `face_integral`     | The area of a curved face, and what adds up over it, from the slopes of the face                                                                | The two rates above                                                               |
| `formula_structure`, `Alike.pieces` | While the slope does not vanish on the skin, no hole opens or closes and no piece comes or goes                                                 | "Keeps its structure" over a range of sliders, as `features_sound` does for boxes |
| `winds_share`, `winds_volume`       | What is added up over the triangles is the volume of what they go round                                                                         | `Mesh.volume6`                                                                    |
| `mesh_skin`, `far_air`              | The triangles of a closed mesh part inside from outside, and far away is air                                                                    | `Mesh.solid`                                                                      |
| `mesh_volume`, `bulges_volume`      | The volume of the solid is what is added up, if the mesh goes round no place twice; for a mesh without a dent a check in whole ticks shows that | `Mesh.volume6`, `Mesh.weighs`                                                     |

Two laws look right and are false. Lean has the counterexamples. Meshes that are good for two parts are not always good for the two joined, because a gap between them can close (`join_not_enough`). And surfaces that lie near one another do not make two solids alike: one can have a hollow where the other is full (`skins_not_enough`).

## Claims about a model of the app

A `.field` file can say more than `E`: products, quotients, sines, powers, choices. These are the files behind the app's own check of a claim, `core/src/claims/`. The decisions: [claims](../../docs/decisions/claims.md).

| Definition            | Says                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `Curves`              | What is assumed of sines, angles, powers of e, logarithms and whole parts, beside `Number`                                                  |
| `F.eval`, `F.ok`      | What a formula of a `.field` file is worth at a point, and whether it is worth anything there: nothing is divided by zero                   |
| `Region.form`         | Where a claim is about: a box, a rod, a tube or a ball, below zero inside. Their sizes may follow the sliders                               |
| `Model.full`, `.deep` | The material of a model with its skin, and without                                                                                          |
| `Kind.means`          | What is claimed: no material in the region, nothing but material in it, or no material outside it. At every point and every slider position |

| Theorem          | In plain words                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `F.range_holds`  | The bounds of a formula over a box hold its value at every point of the box, and it has a value there |
| `taken_eval`     | Taking a sum apart, so that equal parts cancel, never changes what it comes to                        |
| `covers_holds`   | A box that was cut into pieces is settled when every piece is, however it was cut                     |
| `promise_kept`   | What passes is true, everywhere                                                                       |
| `promise_broken` | What is called broken is false, and here is where                                                     |
| `something`      | A model that breaks a claim of being free of material is not nothing                                  |

The steps of a `.field` file that `F` has no word for are written with those it has, in `Steps.lean`, with what each comes to.

`PromisesOracle.lean` answers the questions in `corpus/` with these definitions. `core/examples/promises.rs` asks the shipped checker the same and fails when one answer differs.

## Claims about triangles

Any model of the app is triangles in the end. These files say what may be claimed of a closed mesh, whoever made it.

| Definition                   | Says                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `fairFace`, `Mesh.fair`      | A ray passes no side of a triangle and does not start on one, so that counting is fair. Triangles of no width are allowed               |
| `Mesh.solid`                 | The points a mesh stands for: its triangles, what a fair ray leaves more often than it enters, and what has such points right beside it |
| `Zone.inside`, `Zone.within` | A box, a rod or a ball, without its skin and with it                                                                                    |

| Theorem                                                            | In plain words                                                                                             |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `winds_any`                                                        | On a closed mesh every fair ray from a point counts the same                                               |
| `winds_all`                                                        | Where no triangle enters a region without dents, one ray speaks for every point of it                      |
| `free_sound`, `full_sound`                                         | A region that passes as free holds no material at all, and one that passes as full is nothing but material |
| `wall_full`, `wall_free`                                           | The same for the wall round a hole, which is looked at from a ring of points                               |
| `within_sound`                                                     | When all corners are within a region, all of the solid is                                                  |
| `not_free`, `not_full`, `not_within`                               | What is refused is false, and here is where                                                                |
| `parts_apart`                                                      | Two closed parts keep their distance when their skins do, and the skin of neither is in the other          |
| `gap_sound`                                                        | Two parts that pass keep that gap everywhere, so neither is in the other                                   |
| `gap_refused`, `shared_refused`                                    | A gap that is refused is too small: here are two points that are closer, or one that is in both            |
| `weighs_sound`, `weighs_refused`                                   | A volume that passes is in the range, and one that is refused is not, from wherever it is added up         |
| `det_fits`, `beyond_fits`, `ring_fits`, `apart_fits`, `tight_fits` | The numbers of the check fit in 128 bits                                                                   |

`Air.lean` rests on a table of signs: when a ray turns, a triangle is entered or left only over its sides, for all 688 ways the signs can lie. On a closed mesh every side is there twice, once each way, so what is swept over cancels.

`Meet.lean` shows that a point in both of two parts leads to a place where the skin of the one is in the other: the first skin that a ray from there meets. So it is enough to keep the skins apart and to look from one point of each connected piece, which `Gap.lean` does.

`Cases.lean`, `SettingCases.lean` and `ShapeCases.lean` hold a true case for each check that is accepted, beside a false one that is refused. Most of the false ones are proved false; the others are refused outright, such as a length added to an angle or a mesh with a hole in it.

## Claims about motion and making

What moves, and how it is made, for the same closed meshes. The files behind `core/src/claims/ways.rs` and `making.rs`. The decisions: [motion and making](../../docs/decisions/motion-and-making.md).

| Definition            | Says                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pose`                | Turned about one place and put down at another. `pose_motion`: it bends nothing and can be undone                  |
| `turnBy`, `UpTo`      | A turn about an axis by the pair of a half angle, and the angles from rest to the last one                         |
| `Leg.at`              | Where a part is at each time of one stretch of its way                                                             |
| `Thin m c w p q`      | A line shorter than `w` through material from `p` to `q`, that meets both sides nearly square, as near as `c` says |
| `Print.Under`, `Down` | A place on an underside, and a direction down that is steep enough to print                                        |

| Theorem                                   | In plain words                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `beyond_at`, `pairs_on`                   | A plane that holds at three control values holds at every time between them                          |
| `way_sound`                               | Skins that never touch and solids that are apart at first are apart at every time of the way         |
| `hinge_sound`, `slide_sound`              | A hinge or a slide that passes keeps its gap at every angle, or after every distance                 |
| `hinge_other`                             | It is as good to turn the other part back                                                            |
| `gone_sound`                              | Once out, always out, however far it goes on                                                         |
| `hinge_refused`, `slide_refused`          | A motion that is refused collides on its way: here is the pose, and a point of each part             |
| `thick_sound`, `thin_refused`             | A model that passes has no thin wall anywhere, and one that is refused has one here                  |
| `prints_sound`, `hangs_refused`           | From every underside a way leads down that is steep enough, or here is a place with nothing under it |
| `swept_fits`, `bump_fits`, `made_fits`, … | The numbers fit in 128 bits, and `wide_sound` where they are taken in halves                         |

## What is assumed or not proved

- **A proof about a formula is about the formula.** Nothing here says yet that a mesh stands for its formula. `Represents` says what that means, and a check of real meshes has to show it.
- **The check that ships is Rust, and it is compared, not proved.** It follows `Kind.check` and, for triangles, `Mesh.freeAt`, `fullAt`, `wallAt`, `withinAt`, `gapAt`, `hingeAt`, `slideAt`, `goneAt`, `thickAt` and `printsAt`, and both answer the same made-up questions alike. Kani proves that its numbers are wide enough.
- **A claim about triangles is about the triangles**, taken to 2⁻¹⁸ mm. Whether they are the shape that was meant is the business of `Represents`.
- **A slanted axis is turned upright first**, with ordinary numbers that are rounded to ticks. That a mesh turned in this way is the model is trusted.
- **What rests on something may not be told as resting.** A part starts its way out 0.01 mm off its seat, an underside that touches the top of something else hangs, and an edge sharper than 60° is a thin wall.
- **`check` for `E` has no counterpart in the app.** The app checks claims with `Kind.check`.
- **A check of units does not see a wrong meaning**: a radius for a diameter passes. An author's formula is only as good as `agrees` says.
- **What a turn measures in degrees** is not known here, only that its cosine and sine belong together, or that four whole numbers give it.
- **That a slope does not vanish** is what `formula_structure` and `formula_rate` ask for, and no check finds it yet.
- **That sines, powers of e and the rest are as `Curves` says** has to be shown with Mathlib too.
- **That the real numbers are such numbers** is shown with Mathlib, in [a project of its own](../../mathlib). `mathlib/check.sh` checks it.
- **Whoever reads a model and writes it down as a formula is trusted.** No reader is here.
- Lengths are whole ticks of 0.0001 mm. `E` knows sums, the least, the greatest and roots of two squares, so no sines, no products and no divisions. `F` has them, and its bounds are whole parts of 2⁻³².
