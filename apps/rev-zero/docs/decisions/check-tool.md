# Decisions: the assistant checks its own models

`check_model` works out how the open model does in use, and answers in words, numbers and one picture in colours. It is the sister of `try_model` ([trial-tool.md](trial-tool.md)), which asks what moves. This one asks about parts at rest: whether they hold, how warm they get, and every other kind of [study](studies.md) that the app can work out. What may be said of an answer is in `core/src/protocol/study_end.rs`, with its proofs. `core/src/study/tell.rs` reads the question and writes the answer, and `App/Agent/AnalysisTool.swift` is the tool. Try it on Linux with `cargo run --release --example told`, or with a model and a question of your own.

## D378: One tool with a `kind`, which takes a study in the words of the family

A tool for each analysis would cost the assistant attention in all conversations. So there is one, and its input is the schema of a study as the core makes it. A kind that a lane sets ready is offered from then on, in the description too, and nothing has to be changed here. A kind that is not ready is not named, not even in a refusal.

The words are those of `try_model` where both have them: `kind`, `part`, `towards`, `expecting`. A load of 300 N `towards` `down` is one number and a side, because three numbers with a minus sign in the right place are where a mistake is easily made and hard to see. Two words of the family are left out. There is no `most`, because an analysis works a number out and does not go up to one: limits stand in `expect`. There is no `with`, because what a real thing does to a part at rest is a load. The grid and the pictures are not offered, because the app chooses both better.

A refusal names what there is to choose from, all that is wrong at once.

## D379: "It keeps every limit" is only said when each number is known well enough

The first line is one of four: IT KEEPS EVERY LIMIT, IT DOES NOT KEEP, NOT KNOWN, and NO LIMIT WAS GIVEN. The assistant goes by it, so the first of them must never be wrong. It is said when there is a limit, each one has a number, and the whole reach of that number keeps to it: what it can be off by, and both ends when it goes to and fro. One limit that is broken makes it broken, whatever the others are. A limit on something that has no number is not known, and so is one on a number that nobody can place. Where no bound can be given, as for prints and wood, the engine may still know that a limit is broken. Its "no" is taken then, its "yes" never. `study_end.rs` proves this for any number of limits in any order.

After that comes every number with how far off it can be and where the worst spot is, what was assumed, what an analysis of this kind never looks at, and that it is an estimate. The word "safe" is not used, and the assistant is told not to use it. When a limit is broken it is told to change the model and check again, and not to move a limit that the person gave.

One question takes 90 seconds at most. When it takes longer the answer is that it is not known.

## D380: The assistant's check runs beside the person's, and the question stays only when it says so

Nothing on the screen changes, as for its trials (D353). It checks the idea that it works in. Its engine is another one than that of the person's own checks, because there a new question stops the one before. The questions of several agents wait for each other, so that they do not fill the memory together, and the engine keeps what it worked out until memory runs short. So a check after a small correction costs less.

With `keep` the question goes into the project's folder `studies`, as a step that can be undone. From then on it is one of the project's checks ([verification.md](verification.md)): `run_checks` runs it again after a change, and the person finds it under "Checks" in the menu under the project's name, with the colours, the cut and the pictures. The assistant does that once, when the model is right, and not for each try on the way.

The picture is of what has to be mended: the field of a limit that is broken, then one that is not known, then the first.
