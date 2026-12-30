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

`Cases.lean`, `SettingCases.lean` and `ShapeCases.lean` hold a true case for each check that is accepted, beside a false one that is refused. Most of the false ones are proved false; the others are refused outright, such as a length added to an angle or a mesh with a hole in it.

## What is assumed or not proved

- **A proof about a formula is about the formula.** Nothing here says yet that a mesh stands for its formula. `Represents` says what that means, and a check of real meshes has to show it.
- **Nothing ties these files to the app's code yet.** The check that ships is Rust. It has to follow `check` here and run the same cases.
- **A check of units does not see a wrong meaning**: a radius for a diameter passes. An author's formula is only as good as `agrees` says.
- **What a turn measures in degrees** is not known here, only that its cosine and sine belong together, or that four whole numbers give it.
- **That a slope does not vanish** is what `formula_structure` and `formula_rate` ask for, and no check finds it yet.
- **That the real numbers are such numbers** is shown with Mathlib, in [a project of its own](../../mathlib). `mathlib/check.sh` checks it.
- **Whoever reads a model and writes it down as a formula is trusted.** No reader is here.
- Lengths are whole ticks of 0.0001 mm. A formula knows sums, the least, the greatest and roots of two squares, so no sines, no products of two settings and no divisions.
