# Decisions: the assistant checks its own models

`check_model` works out how the open model does in use, and answers in words, numbers and one picture in colours. It is the sister of `try_model` ([trial-tool.md](trial-tool.md)), which asks what moves. This one asks about parts at rest: whether they hold, how warm they get, and every other kind of [study](studies.md) that the app can work out. What may be said of an answer is in `core/src/protocol/study_end.rs`, with its proofs. `core/src/study/tell.rs` reads the question and writes the answer, and `App/Agent/AnalysisTool.swift` is the tool. Try it on Linux with `cargo run --release --example told`, or with a model and a question of your own.

## D670: Each tool that checks has one question of its own

There are five by now, and an assistant that takes the wrong one gets a true answer to another question.

| Tool           | What it answers                                                                 | What it leaves behind                       |
| -------------- | ------------------------------------------------------------------------------- | ------------------------------------------- |
| `check_claims` | Does it fit, move freely, and can it be made? About the shape, and proved       | Nothing                                     |
| `try_model`    | Does it stand, tip or come off? About what moves, with physics                  | Nothing                                     |
| `check_model`  | Does it hold up in use? A question that is new, or a change that is being tried | Nothing, or the question and its answer     |
| `run_checks`   | Does the model as it is keep all that the project asks of it?                   | The results, which the page of checks shows |
| `ask_model`    | Something that no other result has told, by a script                            | Nothing                                     |

So `check_model` is where a question begins, and `run_checks` is where it stays. The assistant tries and mends with the first as often as it likes. When the model is right it says `keep`, and from then on the question is asked of every version, by the app and not by the assistant's memory. The two are not one tool, because `run_checks` takes no question: it could not try anything without writing it into the project first, and every half idea would be a check that has to pass.

The descriptions of the tools say where one question ends and the other begins.

## D378: One tool with a `kind`, which takes a study in the words of the family

A tool for each analysis would cost the assistant attention in all conversations. So there is one, and its input is the schema of a study as the core makes it. A kind that a lane sets ready is offered from then on, in the description too, and nothing has to be changed here. A kind that is not ready is not named, not even in a refusal.

The words are those of `try_model` where both have them: `kind`, `part`, `towards`, `expecting`. A load of 300 N `towards` `down` is one number and a side, because three numbers with a minus sign in the right place are where a mistake is easily made and hard to see. Two words of the family are left out. There is no `most`, because an analysis works a number out and does not go up to one: limits stand in `expect`. There is no `with`, because what a real thing does to a part at rest is a load. The grid and the pictures are not offered, because the app chooses both better. The numbers that a limit can be on stand in one line of words, with the form of a limit once and not thirty times, because the assistant reads all of it in every conversation.

A refusal names what there is to choose from, all that is wrong at once.

## D379: "It keeps every limit" is only said when each number is known well enough

The first line is one of four: IT KEEPS EVERY LIMIT, IT DOES NOT KEEP, NOT KNOWN, and NO LIMIT WAS GIVEN. The assistant goes by it, so the first of them must never be wrong. It is said when there is a limit, each one has a number, and the whole reach of that number keeps to it: both ends of what the engine is sure of (D672). One limit that is broken makes it broken, whatever the others are. A limit on something that has no number is not known, and so is one on a number that nobody can place. Where no bound can be given, as for some prints and wood, the engine may still know that a limit is broken. Its "no" is taken then, its "yes" never. `study_end.rs` proves this for any number of limits in any order.

After that comes what the analysis found that no number says, such as that a part stays bent, and every number with how far off it can be and where the worst spot is, what was assumed, what an analysis of this kind never looks at, and that it is an estimate. The word "safe" is not used, and the assistant is told not to use it. When a limit is broken it is told to change the model and check again, and not to move a limit that the person gave.

One question takes 90 seconds at most. When it takes longer the answer is that it is not known.

## D380: The assistant's check runs beside the person's, and the question stays only when it says so

Nothing on the screen changes, as for its trials (D353). It checks the idea that it works in. Its engine is another one than that of the person's own checks, because there a new question stops the one before. The questions of several agents wait for each other, so that they do not fill the memory together, and the engine keeps what it worked out until memory runs short. So a check after a small correction costs less.

With `keep` the question goes into the project's folder `studies`, as a step that can be undone. From then on it is one of the project's checks ([verification.md](verification.md)): `run_checks` runs it again after a change (D671), and the person finds it under "Checks" in the menu under the project's name, with the colours, the cut and the pictures. The assistant does that once, when the model is right, and not for each try on the way.

The picture is of what has to be mended: the field of a limit that is broken, then one that is not known, then the first.

## D671: A question that is kept brings its answer

The assistant has just worked the answer out, which can take a minute. A check that has not run would make it wait for the same once more, or end its turn with something open. So the answer goes to where the project's results are kept, under the name of what it read. The list finds it there only when the kept question, read back from its file, asks the same of the same model (D571). An answer of an older version stands for nothing, as ever.

It is still the app's own code that writes the result, from the engine's own numbers (D551). The assistant hands over a question and never an answer. What was asked without `keep` leaves nothing behind.

`told.rs` keeps the answer of every question that it asks, looks it up as the project does, and fails when the project would work it out again or would say something else of it.

## D672: Both tools judge a limit by one rule

The first version worked out for itself how far a number can be from the truth, from two shares that not every engine has. It never called a limit on warping, on a flow or on a printed part's strength kept, while the project's checks did. Now both take the two ends that the engine is sure of (`StudyFinding.sure`, D572), and both call `judged` in `core/src/protocol/verify.rs`. So a question that is kept as "keeps every limit" passes on the page of checks too.

One difference stays, on purpose. The engine may know that a part gives way where nobody can place the number. `check_model` says so, and the page says "Not clear". Neither lets it pass.

## D673: A part that gives way keeps nothing

A steel arm that may bend by 5 mm bends by 2.3 mm under 300 N, and stays bent. The limit is kept, and the arm is ruined. So a study that says how many times its load a part takes has a limit that nobody has to give: a safety above 1. `check_model` counts it, also when no limit was given at all. When it is kept, that alone never makes the answer "it keeps every limit", because nobody asked. Kani proves both.

The project's checks count it as well, for every study with a limit. A study without one stays a question, with no pass and no fail. Whoever wants another safety gives it, and then that one counts.

## D674: What nobody can know is not tried again

"Not known" has two causes. When the limit lies within the error, a better model moves the number away from it, and the assistant is told to change the model. When nobody knows how far off the number can be, as for the pull of a magnet, no model would help, and the assistant would go on for ever. So it is told that, and to give the person the number and what is not known about it.

The lightest shape is such a case too. What the analysis leaves of a block is a sketch, and nobody can say how strong a sketch is, so a limit there never ends as kept. The answer says how much of the material is enough, and the drawn part is checked with a study of strength. A question whose limit nobody can judge would keep the project from ever being complete, so the assistant is told to keep it without the limit.
