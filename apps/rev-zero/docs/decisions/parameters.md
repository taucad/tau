# Decisions: the sizes of a model

What a number of a model counts, and how a person sees, types and says it. The rules are in `core/src/protocol/units.rs`, `typed.rs` and `steps.rs`, with their proofs. `core/src/values.rs` turns the model's numbers into theirs and has the words. The whole plan is the charter on differentiable and provable kernels, K15 to K25.

## D470: A model says what its numbers count, and the app never guesses it

A size had a name and a number. So “twist to 9 cm” made a twist of 90 degrees, and “waves to 10 mm” made ten waves. Of 23 such phrases, 7 set a wrong value. With the unit known, all 23 are right or refused.

- **The unit stands at the end of the comment above the value:** `// Width of the box (mm)`. Only known words count, so other words in brackets stay words. After the range it would take the slider away, because OpenSCAD's Customizer reads that line. An older app shows the unit as part of the description.
- **`(count)` is for whole things and `(share)` for a part of one.** Physics gives an angle, a count and a share no dimension, but nobody may turn one into another. So each is a quantity of its own.
- **A joint needs no comment.** One that turns is in degrees, and one that slides is in the assembly's own unit of length.
- **Without a unit the number stands bare, as before.** Guessing from the name was right in most models and wrong where it matters: `sideTwist` counts sides, and `height` in the storage box counts squares of 42 mm.

## D471: The number in the model is the only truth

What is seen is worked out from the model and never written back. A field that is left as it was changes nothing. Without that rule, 80 mm shown as 3.150 in would become 80.01 mm when the field is left.

Sizes are whole millionths of the model's own unit, so 1/64 in is exact. The rounding is proved in Lean for numbers of any length (`specs/units`), reading what is typed in Kani for text of any length.

## D472: What is typed may have its own unit, and what cannot be meant is refused with a reason

`2.5 cm`, `1/4 in`, `3 1/2"` and `90°` are read as they are. A length for an angle, half a tooth, or “1,234”, which can be read in two ways, changes nothing. The words stay in the field, and the reason stands under them. The assistant's values go through the same reader, so it hears the same reason.

A slider without a range of its own goes by what it counts: whole numbers for things, whole degrees for angles, up to 1 for shares.

## D473: A Replicad model says its units, ranges and choices round the value itself

`width: mm(100, [80, 160])` from `@taucad/params` is a function that gives back the plain number, so a model gets the numbers it always got. The unit, the range, the step and the choices are read from the text, without running it (`core/replicad/src/params.rs`). Comments as in D470 go on working.

- **Inside a model a length is in mm, an angle in degrees, a weight in g and a volume in mm³, however it was written.** `inch(2)` is 50.8 there. The person sees and types inches, and the slider steps in tenths of one.
- **There is no `percent`.** Half of the test writers took `percent(45)` for 0.45 and half for 45. `share(0.45)` can be read in one way only.
- **A unit that is not known stops the model, with the line to write instead.** Everything else that cannot be meant is a warning in one sentence with its line: a range written backwards, a first value outside its range or its choices, an angle in degrees given to `Math.sin`, or grams added to millimetres.

## D474: A model says what follows from its sizes, and which rules they have to keep

`export const facts` names amounts, such as the room for the hand, and rules, such as a blend that stays on the foot. Both are read from the text and worked out with every step of a slider, before anything is built.

- **A rule moves the ends of the sliders that it speaks of,** as far as the other values leave room, and the rule's name stands under a slider that has come to such an end. An end is worked out only where the rule goes evenly with the value. When that is so, where the end lies, and which units go together are in `core/src/protocol/formulas.rs`, proved in Kani. Elsewhere the rule only says whether it holds. That a step never passes the rule and gives up no step more than it must is proved in Kani (`core/proofs/src/steps.rs`).
- **A typed value may break a rule.** Then the rule says so in the list, and the assistant reads it as a problem. Refusing would leave no way to change two values one after the other.
- **Units are followed through the sums.** What is certain to be wrong is said. Where a plain number was multiplied in, as in `holes * 12`, nothing is said, because the 12 may be a size.

An OpenSCAD model says its rules with `assert(wall < width / 4, "The wall leaves room inside");` at the top level. One without words is for whoever writes the model, and is not shown.

## D475: A wish names the one size that gives way for it

`'Room for the hand': solve(p.reach, p.reach - p.bar / 2, mm(38, [25, 70]))` stands in `facts`. A person sets the room for the hand, and the reach follows. So a thicker bar stands higher.

- **The wish takes the place of the size that gives way,** in the panel, for the assistant and in speech, with its own unit and range. That size is then one of the amounts that are worked out, and cannot be set.
- **A wish that the text can answer is answered at once.** One that is measured on the finished model, such as `made.volume` or `made.size.z`, is sought: the model is built with one size after another until it is right within a fifth of a percent. Every second try is a guess along a straight line, and the others halve what is left. That it ends, stays in the range, finds what exists where the measure rises or falls evenly, and claims nothing that the model did not say is proved in Kani (`core/proofs/src/seek.rs`).
- **One that cannot be met says how near it gets**: “Volume: 233 ml is as near as it gets to 3 l”. The nearest is shown. If the model does not build at an end of the range, the search starts again nearer to what the author wrote, and goes back towards that end if the answer lies there. It gives up after eight such steps.
- **It holds.** When another size changes, it is worked out again. The answer from before is tried first, so most changes cost one build.
- **Several wishes** are met one after another, at most three times round. Two that name the same size, or that go by each other's, are refused with a sentence.

- **A weight can be wished for** where the model says what its parts are made of (D357): `weight: solve(p.depth, made.mass, grams(250, [150, 500]))`. It is the same weight that the app shows for the parts. If a part names no material, the size stays as it was after one build, and the wish says which part it is. A rule such as `made.mass <= grams(400)` gives a warning for the same reason.

Rules and wishes do not depend on the kernel (`core/src/scripted.rs`): SolidGrad works them out as Replicad does. When both kernels are compared, both build the sizes that the wishes led to, and neither looks for its own.

How much fits into a model, `made.capacity`, is not measured yet and is refused with a sentence.

## D476: Parts of an assembly share a value through the assembly

Before, one size stood in several files as a number of its own. In seven examples, 58 sizes stood in 88 places. Now the assembly has a value with a unit and a range, and says at each part what its value `is`: `shaft + fit`. The form is in `core/src/usd/driven.rs`, and the gearbox is the first to use it.

- **No part knows of another,** so a housing in TypeScript and a wheel in OpenSCAD can share a shaft. A name means a value of the same prim, or of the nearest one that it stands in.
- **A formula is written as in OpenSCAD.** It can stand at a value of a part, at a joint's value and at a place. Places are worked out in millimetres and written in the assembly's own unit.
- **A value that follows others cannot be set.** The answer names the formula, so that the right one is changed.
- **A part's range is a promise that it works there.** A shared slider ends where the first part could not follow, with that part's name under it.
- **The number beside a formula is a copy for other programs.** Rev0 never reads it.
