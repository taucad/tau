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
