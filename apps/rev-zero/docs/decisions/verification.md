# Decisions: the checklist of a part

Every part has a list of tests, and so has the whole model. A part is complete when every test that it needs passes. The rules are in `core/src/protocol/verify.rs`, what they rest on is proved in [specs/verify](../../specs/verify/README.md), and the results are kept by `core/src/verify/`.

## D546: How a test stands is worked out, and never stored

A test has a name for all that it reads of the model now. A result is kept under the name that it was worked out from. If the two are the same, the result stands. So there is nothing to mark as out of date and nothing to forget to mark, every version of a project has its own list, and an undo brings the results back.

## D547: Everything a test reads has a name, and so has the test

The name of a test is made from the names of what it reads and from the version of the code that works it out. A place that a test does not read is not in it. How several parts lie to each other is in it, and where they stand together is not.

## D549: Which tests a part needs is worked out for each version

A fixed list would not have the fit of two parts that did not touch when it was written. The list is made from the model as it is, so a new contact shows as a test that has not run, and nothing that passed before hides it. A part that nothing is asked of shows as open.

## D550: Complete means that every test passed

"Not clear" is not passed: the limit lies within how far off the answer can be, or nobody knows how far off it is. A test that was set aside, or that the app has no way to run yet, is named beside the result, and then the part has "passed so far" and is not complete.

## D551: Results are kept outside the project's files

The assistant and other programs can write those, and whoever can write a result can write a pass. A result goes into the app's own folder for the project, by the code that ran the test. What a file of the project says about a test is a report.

A result is one small file for each test, with the last 32 states of the model that it was run for. A damaged file reads as no result, and the test runs again.

## D553: Quick tests run by themselves, heavy ones when somebody asks

A heavy test costs battery and heat. One that has an answer for the model as it is runs for nobody, also when the answer is not clear: it would be the same again.

## D554: Only the person sets a test aside

The easiest way to pass is to drop the test, so the assistant cannot. The list goes on showing it.

## D556: The assistant works until the tests pass, or says what is open

When it wants to end a turn that changed the model, quick tests are waited for. If a test fails or is open it is told and goes on, three times at most. Then the turn ends and names what does not pass. Kani proves that no such turn ends as if all were well, and that every one ends.

## D561: The checks are a layer of their own, and what it says came out is a report

A project's checks are written beside the model and never into it. Each test is a prim under `/Checks`, with a relationship to its part and, when copies of a part share it, to each of them, and the file of its study or claim. The part gets `TauCheckedAPI` and names its tests, so that other programs find the way in both directions. All parts are listed, because one that nothing is asked of has to show. `core/src/verify/names.rs` is the only file that spells the names.

There are two uses. What the project itself asks goes with its versions and says nothing of results (`checks_asked`). An export also has the state of each test, its numbers and the name of what it read, so that somebody else can run it again and compare (`checks_report`).

**A state in a file is never evidence.** Anybody can write one. So it is read as a `SaidState`, which the rules for "complete" do not take, and a `SaidResult`, which the record does not take. Kani proves that no state is read as another one, and CI reads a file in which every "failed" was turned into "passed": nothing passes by it.

## D562: The name of a test's prim is made from its id alone, and gives it back

USD allows letters, digits and lines in a name. A usual way out is to turn every other sign into a line, and then `a-b` and `a_b` are one test. Ours writes a line twice and any other sign as a line and its two digits: `studies/shelf` is `studies_2fshelf`. It looks odd, and no two ids can meet. The name of one test does not depend on the others, so a layer over another speaks of the same tests. Kani proves the step for one sign with anything behind it, which by induction covers ids of every length.

## D563: USD and JSON say the same, and the checks lie over an exported model

Both forms are read back as soon as they are written and compared, as for studies (D366). The `study.json` beside a shared report holds this JSON with one test in it (D680).

For an export the layer has the model as its layer below (`checks_over_model`), so whoever opens `checks.usda` sees the model with its checks, and `model.usdz` stays the file that a phone shows. USD takes the unit and the way up from the uppermost layer only, so both are copied from the model. A part that the model does not have is refused and not made up. The files of studies and claims go beside the layer. `scripts/checks.py` opens all of it with OpenUSD's own reader and rules.

A person gets this as one zip from the project's menu, Share, "Model with its checks (USD)". It is offered while the list is of the model on the screen. The parts of a script are no prims in the file that it is exported as. Its checks name their parts and lead to none.

## D571: A result is found by the name of what it read, whichever test it was for

A copy that becomes a part of its own, a part with another name and two tests that ask the same all find the result that is there. So each result is kept twice: under its test, for the history that an undo needs, and under its name. A name says how the answer was worked out, so two kinds of test never share one.

That only holds when a test can read nothing that its name leaves out, so the code gives it nothing else. A place reaches a test as the whole steps that are in the name, and not as the finer number that they were made from. A solver gets nothing in the stead of a part that the study neither looks at nor names. And a run names once more what it was handed, and gives no result when that is another name than the list had, such as after a change in between. Lean proves that two different inputs are never written down the same, and that an answer found under its own name is what a run would give now.

## D572: Limits stand beside kept numbers

A study's result keeps its numbers and how far off each can be. That is the two numbers its engine is sure of (`StudyFinding.sure`), because each engine knows it in a way of its own: a bound of the sums and the grid, a range that was measured for a flow, half of the answer for warping. The limits come from the study as it is now, whenever the list is made. Another limit needs no new run. A limit on something that the answer does not say is not kept. A study without a limit is a question: it is shown with its answer and no count has it. One with a limit fails when its part gives way under the load, also when nobody put a limit on that (D673 in [check-tool.md](check-tool.md)).

## D573: Which parts are in each other is asked of assemblies only

Two real parts cannot take the same space. In a script that joins its named parts into one thing they do, on purpose. One test for each part looks at all of its neighbours, so the list grows with the parts and not with the pairs. The answer for a pair is kept by the pair, and the other part does not ask again.

What two parts share counts when it is thicker than 0.05 mm on average: a shaft in a hole of its own size shares a thin film, because both are drawn with flat facets. A deep and a very thin contact that are connected can hide behind that average.

## D574: Places are named in steps whose borders lie beside the sizes that people choose

How two parts lie to each other is named in hundredths of a millimetre. A part far from the origin is off by some hundred-thousandths. With borders on the halves of a step, 0.125 mm would fall now into one step and now into the next. Now and then the noise crosses a border all the same, and then a quick test runs once more than it had to. No result is wrong for it.

## D555: Whether a part can be made is asked of its own way

A printed case has bought screws and may have a lid that is cut from a block. So the question follows the way each part is made (D613), and not the project's design. What is bought, and what nobody can say the way of, is asked nothing, and so is a part whose pieces are made in several ways. Each way has a question with an id of its own, and the id is in the name of what the test read. So an answer for one way never counts for another, and a pick that is undone brings its answer back.

## D575: "It prints without supports" is tried on six sides

The part as it stands in an assembly says nothing about how it is laid on a printer. When one of the six ways needs no supports, it passes and the result says which. When none does it is not clear and no failure, because supports are a way to print.

For resin, a sealed hollow fails, because the liquid cannot leave it. For machining it fails too, because no cutter gets in. A place that no straight cutter reaches, or a sharp inside corner, is not clear and no failure: a lathe or another cutter may do it. Parts whose name says that they are bought, such as screws, are not asked whether they can be cut.

## D568: The shape and the tests are one check, with one count

The turn had a check of its shape already, which sends the assistant back three times at most (`turns.rs`). The tests join it: the worse of the two verdicts counts, and there is one count of three and not two. Threads and workers end by the same rule, with nothing new in the tree of agents. Kani proves that the turn the app runs does what `turn_tests` says in every state, and that nothing found of the shape hides an open test. `cargo run --example passing` plays 1,500 turns of an assistant that does as it likes.

- **Only the parts that a turn touched are its work**: one of their tests reads something else than when the turn began. Another thread may be at work on the rest, and what somebody else left open is not corrected by whoever comes next. One that leads others answers for the whole.
- **Quick tests are waited for once**, 20 seconds at the end of a turn and 3 after a change. One that never answers counts as not run. So nobody waits for ever, and it is not passed over either.
- **Tests that ran are looked at before the turn ends**, though the model is the same, or a heavy test that passes now would be told as open.

## D569: Quick tests answer with the change, and heavy ones run once at the end

The result of every tool that changes the model says how the tests of the changed parts stand, with the quick ones run. So the assistant corrects with many fast answers. Heavy ones run when it calls `run_checks`, and it is told to leave them until no other test fails. A test with an answer for the model as it is runs for nobody (D553). Copies of a part share a test, so it runs once and is told once. The tool is offered only where the app has tests to run.

## D570: What stays open is said by the app

When a turn ends with something open, the app names it under the assistant's words, whatever the assistant says: up to three tests by name for each way of being open. It never says that a part is safe. The assistant is told that a limit or a load which the person gave stays as it is. That is an instruction and not a rule: the project does not record yet who set a limit.

A test that asks less than when the turn began is said as well: one that is gone while its part is there, that the app can no longer run, or whose limit lets more pass. The assistant is told once and may stand by it, because the person may have asked for it. The app says what changed and not who was right. Kani proves that the assistant hears of it before such a turn ends, or that the turn ends open. A question that was edited, such as one with a smaller load, is said too. Whether it asks less nobody can say in general, so the words are only that it is asked differently.

## D564: The checks are in the parts list and in the project's menu

A person looks at a part and wants to know if it is all right, so each row of the parts list ends with a sign, and a tap opens that part's checks. The row above them stands for the whole. The menu under the project's name has one entry, "Checks", with the count under it, and on a Mac it is in the View menu (⌘5). Nothing stands over the bar, because few people look at checks at every moment.

The page has every study of the project, so "Checks" stands in both menus where "Check heat" and "Check the model" would be (D373). Those two are offered only in an app without the page.

There is one page, `App/Verify/ChecksPage.swift`, for everything and for one part. It shows the parts in the order of their list and does not sort by what fails, because rows that change places while checks run cannot be tapped. "Only what does not pass" makes a long list short.

## D565: A sign speaks of the model on the screen, or says nothing

After a change it takes a moment until the list is worked out again. Until then the old list is about another model, so every sign turns to "comparing" and nothing can be done with a check. `verify_page.rs` proves that the sign for "passes" is only on what passes for the model on the screen, that a failure is never hidden by another sign, and that "all" is said only of what is complete.

Copies of a part share their checks, and a check that several parts share is counted and run once. Each sign has a shape of its own and words for VoiceOver, so nothing rests on its colour.

## D566: What can be done with one check

A long hold on a check, and its own page, offer what is possible now: show it on the model, share it, run it, stop it, set it aside or take it in again. A result goes on the model and into a report only when it is of the model on the screen. Old colours on a new shape would be a lie, and a report names the version it is of. An old result still shows its numbers, and says that they are from before the change.

A check with an answer is not run again, whoever asks (D553), so "Run again" is there only for one that is out of date.

A study without a limit has an answer and nothing to pass. The page is the one place for all of a project's studies, so it shows these too, in a group "Answers" below the parts. They have their numbers and no sign of a test, are in no count, and cannot be set aside. `verify_page.rs` proves that an answer never has the sign of a verdict.

## D567: Sharing a check makes a report

There is one way to share, which is a report of the project (`artifacts.md`). "Share" writes one from the result, with its pictures where its colours are kept, and opens it. From there it goes out as a PDF or as a link. A second tap on the same result opens the same report.

## D680: The record of a study lies beside its report

A report of a study has a file `study.json`, wherever it is made: from the page of checks or from the results on the model. Who opens a link sees the report's folder and nothing else of the project (D461), so the file is whole in itself. It has the study with its loads, limits and material, the result as D563 writes it, the version of the project that has the model, and a sentence that all of it is an estimate. Both parts are the JSON that the app writes elsewhere, and `core/src/verify/shared.rs` reads the file back before it lets it go.

The report ends with the version and names the file. When the version cannot be told, because the project could not be saved or the model is an idea that nobody chose, both leave it out.

## D681: The record has a verdict only on the limits it shows

The verdict is worked out from the study in the file, not copied from the list, so an edited limit cannot leave an old one behind. A study without a limit is `answered`, a word that no list of tests has: there was nothing to pass. Kani proves that a record says `passed` only when there was a limit and it was kept, and that it says what the list says of the same result. No word of ours says that a part is safe (D349). Like every file, a record is what somebody wrote and never evidence.

## D682: What was assumed is kept with the numbers

A kept result had its numbers and not what was taken for granted, so a report that was made after the app had been closed did not say it. Now both stay together, in the app and in the USD and JSON of the checks. Of results that were kept before this, only what the person set aside is read. The tests run once more.
