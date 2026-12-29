# What a shape is, and what is proved about it

One base for all that Rev0 proves about geometry. A solid is a set of points. A formula, a mesh or an assembly has a meaning as such a set, and what is claimed, checked or simulated is claimed about the set. Why it is done this way: [the decisions](../../docs/decisions/geometry-proofs.md). Where it is going: the charter of the provable kernels in taucad/tau-brain.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the files, each after those it imports, and the axioms a theorem may rest on. Lean's own library is all they use. A new file is added there, stays in the namespace `Geo`, and ends with one `#print axioms` line for each theorem.

## What a person has to read

A proof is worth as much as the definitions it speaks of. These are the ones to read; the rest is checked by Lean.

| Definition                            | Says                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Number`                              | What is assumed of numbers: they add, multiply and are ordered as usual, and roots exist. The real numbers are such  |
| `E.eval`, `E.solid`, `E.space`        | What a formula is worth at a point, and which points are material: those where it is not above zero                  |
| `slab`, `disc`, `ball`, `join`, `cut` | The shapes. `slab_means`, `cut_means` and their like prove that each is what its name says                           |
| `Claim.means`                         | What each claim says about points: solid, empty, inside, clear, grows, shrinks, ignores                              |
| `Represents M S e`                    | What is material in one has material of the other within `e`, and what is air in one has air of the other within `e` |
| `Apart d S T`                         | No point of the one is nearer than `d` to a point of the other                                                       |
| `Content`                             | What is asked of a way to measure volume                                                                             |

## What holds

| Theorem                                           | In plain words                                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `claim_sound`                                     | If the check says yes, the claim is true at every point and every slider position, whoever made the evidence                |
| `under_claim`                                     | The same at every setting that obeys the rules a model states                                                               |
| `false_refused`                                   | No evidence gets a false claim through                                                                                      |
| `refuted_claim`, `refuted_clear`, `refuted_*`     | A counterexample is one, for certain                                                                                        |
| `volume_sound`                                    | The two numbers enclose the volume                                                                                          |
| `gentle_sound`, `rises_sound`, `spare_sound`      | How fast a formula can change, what a slider does to a shape, and how far a slider can go on the strength of the spare room |
| `Represents.trans`                                | From shape to surface and from surface to triangles: what each may be off adds up                                           |
| `Represents.ball`, `Represents.room_for`          | Where a tool a little larger fits, or is all in material, in the one, the tool does in the other                            |
| `Represents.apart`                                | A gap between two shapes is there between their meshes, less what each may be off                                           |
| `solid_carries`, `empty_carries`, `clear_carries` | A claim proved about a formula, read as a fact about its mesh                                                               |

Two laws look right and are false. Lean has the counterexamples. Meshes that are good for two parts are not always good for the two joined, because a gap between them can close (`join_not_enough`). And surfaces that lie near one another do not make two solids alike: one can have a hollow where the other is full (`skins_not_enough`).

## Claims about a model of the app

A `.field` file can say more than `E`: products, quotients, sines, powers, choices. These are the files behind the app's own check of a claim, `core/src/claims/`. The decisions: [claims](../../docs/decisions/claims.md).

| Definition               | Says                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Curves`                 | What is assumed of sines, angles, powers of e, logarithms and whole parts, beside `Number`                                                |
| `F.eval`, `F.ok`         | What a formula of a `.field` file is worth at a point, and whether it is worth anything there: nothing is divided by zero                 |
| `Region.form`            | Where a claim is about: a box, a rod, a tube or a ball, below zero inside. Their sizes may follow the sliders                             |
| `Model.full`, `.deep`    | The material of a model with its skin, and without                                                                                        |
| `Kind.means`             | What is claimed: no material in the region, nothing but material in it, or no material outside it. At every point and every slider position |

| Theorem          | In plain words                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `F.range_holds`  | The bounds of a formula over a box hold its value at every point of the box, and it has a value there      |
| `taken_eval`     | Taking a sum apart, so that equal parts cancel, never changes what it comes to                             |
| `covers_holds`   | A box that was cut into pieces is settled when every piece is, however it was cut                          |
| `promise_kept`   | What passes is true, everywhere                                                                            |
| `promise_broken` | What is called broken is false, and here is where                                                          |
| `something`      | A model that breaks a claim of being free of material is not nothing                                       |

The steps of a `.field` file that `F` has no word for are written with those it has, in `Steps.lean`, with what each comes to.

`PromisesOracle.lean` answers the questions in `corpus/` with these definitions. `core/examples/promises.rs` asks the shipped checker the same and fails when one answer differs.

`Cases.lean` holds a true claim of each kind that is accepted, beside a false one that differs by little and is proved false.

## What is assumed or not proved

- **A proof about a formula is about the formula.** Nothing here says yet that a mesh stands for its formula. `Represents` says what that means, and a check of real meshes has to show it.
- **The check that ships is Rust, and it is compared, not proved.** It follows `Kind.check`, and both answer the same made-up questions alike. Kani proves that its numbers are wide enough.
- **`check` for `E` has no counterpart in the app.** The app checks claims with `Kind.check`.
- **That sines, powers of e and the rest are as `Curves` says** has to be shown with Mathlib too.
- **That the real numbers are such numbers** is shown with Mathlib, in a project of its own.
- **Whoever reads a model and writes it down as a formula is trusted.** No reader is here.
- Lengths are whole ticks of 0.0001 mm. `E` knows sums, the least, the greatest and roots of two squares, so no sines, no products and no divisions. `F` has them, and its bounds are whole parts of 2⁻³².
