# Decisions: studies

A study is a question about a model: does this bracket hold 300 N, how hot does this box get. The code is in `core/src/study/`, and its rules are in `core/src/protocol/study.rs`.

## D365: A study is plain data, and says what is asked and never how it is worked out

The assistant's tool, "Check it" and a script all make the same `Study`: the part, how it is held, the loads, what the answer should be, and how far off it may be. It names no engine. It can ask for a grid, but nobody has to. Because it is data it has a name, so its answer can be kept, found again and skipped. A study that was a program calling a solver could not.

- **One word for each question a person has**, 13 kinds, and not one for each row of the charter. Pressure and spinning are loads of `strength`, and a printed part is a material.
- **The words stand in one table** (`words.rs`), each with its unit. The JSON, its schema, the USD and the messages follow from it, and the compiler checks that the tables fit together. A lane that works out something new adds its row there.
- **A kind is offered to the assistant only when it works** (`is_ready`), so that it cannot promise the others.
- **What is wrong is said in sentences, all of it at once**, because the assistant reads them and corrects itself.

- **A script gives the same data and nothing else** (`script.rs`). `export default study({ … })` runs once, its data goes through the same checks as the JSON, and what runs later does not know that there was a script. The helpers are in `core/replicad/js/study.ts`. Studies stand in `studies/`, one to a file.
- **A project can measure something of its own.** `measure('slope', 'mm', ({ bend }) => …)` is a function that turns a result into one number, and a study puts a limit on it by its name. It cannot be data, so the study names the script it is in, and the words of the app keep their one meaning. A change to the script costs a judgement and no solve. Nobody knows how far off such a number is, and the result says so.
- **A study can bring the law of its material, and with it an equation of its own.** `flows((u, v) => 0.2 * dot(grad(u), grad(v)))` is an energy in TypeScript, and what the study keeps of it is a small matrix, so it can stand in JSON and USD like the rest. The kind `equation` is for anything that flows from high to low and has no word here. The core looks at the matrix with exact fractions and refuses one that gives energy from nothing. `specs/study-law/OwnLaw.lean` proves that what it lets through is sound. An energy that is no matrix, such as one that grows with the fourth power, cannot be said this way.
- **An equation of its own is solved as heat at rest is** (`equation.rs`), because it is the same equation: the number stands for the temperature and a source for watts. It has heat's proved bound, also for a law that differs by direction. Lengths count in metres there, so a law is what flows through a square metre for a slope of 1 in a metre. The soap film among the examples asks one: its height under a breath, 0.1% off the known sum for a square (0.0737).
- **Scripts run where Replicad's run**, so they are off in the app until its licence question is settled. The JSON and the assistant's tool do not need them.

## D366: Studies are written as our own JSON and as a USD layer, and nothing is written that would read back as another study

We found no accepted JSON form of USD, so the JSON is ours, small, with a schema and a version. In USD a study is a prim `Study` in a layer of its own, so the model's file is not touched. `names.rs` is the only file that spells its names. A part whose name is a USD path is a relationship, so that other programs can follow it. Any other name is a text.

Both are read back as soon as they are written, and compared with the study. If they differ, the caller gets an error and not a file. So "without loss" does not rest on how a library below treats a quote or the last digit of a number.

## D367: Loads are solved one by one, each as if it were 1, in a material whose stiffness is 1

Answers to such problems add up. So a heavier load, another mix and a stiffer material with the same Poisson's ratio cost an addition and no solve. An answer also never depends on what was asked before it. `specs/study/KeptAnswers.lean` proves that the sum answers the study as it is.

Three things do not divide out, and there the solve sees the real values:

- **Air at a surface.** It takes heat away at a pace of its own, whatever the part is made of. The Lean file has the proof that no factor makes up for it.
- **Time.** A part that warms up also has to store heat.
- **Kinds where twice the load is not twice the answer**: flow, buckling and tones. They are solved whole, and only exactly the same question is spared.

## D368: A mix of loads says how far off it is as a whole, and loads that nearly cancel are solved better

Two answers that are each good to 5% can leave a difference that is mostly error. So the errors are added up and compared with the size of the sum. If that is not good enough, the single answers are improved, up to three times. After that the result says that nobody knows how far off it is. The Lean file proves that the share is of the exact answer, which nobody has seen, and not of the one that came out.

This holds for the error of the solver, measured in energy. How far the grid is from the real part is another question (`StudyOff.grid`).

## D369: A result stands as long as nothing it was made from has changed, and nothing runs unless somebody asks

A result has the name of everything the study reads: the shape, the grid, how it is held, the material's values, the loads, the limits, and the version of the app. The part's name, its colour, where it stands and the other parts are not in it. A result under another name is shown as an older one, or not at all. An undo brings the old name back, and with it the result.

`study_run_step` decides when something runs: when the person or the assistant asked, the model is on screen and no finger is. A change of the model stops the run. A failure is not tried again by itself. Kani proves for every state and event that a result which is said to stand came from a whole run of exactly what is asked now.
