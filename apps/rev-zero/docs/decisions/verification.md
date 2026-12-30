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

Both forms are read back as soon as they are written and compared, as for studies (D366). The JSON is also what the `study.json` of a report holds, with one test in it.

For an export the layer has the model as its layer below (`checks_over_model`), so whoever opens `checks.usda` sees the model with its checks, and `model.usdz` stays the file that a phone shows. USD takes the unit and the way up from the uppermost layer only, so both are copied from the model. A part that the model does not have is refused and not made up. The files of studies and claims go beside the layer. `scripts/checks.py` opens all of it with OpenUSD's own reader and rules.

## D568: The shape and the tests are one check, with one count

The turn had a check of its shape already, which sends the assistant back three times at most (`turns.rs`). The tests join it: the worse of the two verdicts counts, and there is one count of three and not two. Threads and workers end by the same rule, with nothing new in the tree of agents. Kani proves that the turn the app runs does what `turn_tests` says in every state, and that nothing found of the shape hides an open test. `cargo run --example passing` plays 1,500 turns of an assistant that does as it likes.

- **Only the parts that a turn touched are its work**: one of their tests reads something else than when the turn began. Another thread may be at work on the rest, and what somebody else left open is not corrected by whoever comes next. One that leads others answers for the whole.
- **Quick tests are waited for once**, 20 seconds at the end of a turn and 3 after a change. One that never answers counts as not run. So nobody waits for ever, and it is not passed over either.
- **Tests that ran are looked at before the turn ends**, though the model is the same, or a heavy test that passes now would be told as open.

## D569: Quick tests answer with the change, and heavy ones run once at the end

The result of every tool that changes the model says how the tests of the changed parts stand, with the quick ones run. So the assistant corrects with many fast answers. Heavy ones run when it calls `run_checks`, and it is told to leave them until no other test fails. A test with an answer for the model as it is runs for nobody (D553). Copies of a part share a test, so it runs once and is told once. The tool is offered only where the app has tests to run.

## D570: What stays open is said by the app

When a turn ends with something open, the app names it under the assistant's words, whatever the assistant says: up to three tests by name for each way of being open. It never says that a part is safe. The assistant is told that a limit or a load which the person gave stays as it is. That is an instruction and not a rule: the project does not record yet who set a limit.

A test that asks less than when the turn began is said as well: one that is gone while its part is there, that the app can no longer run, or whose limit lets more pass. The assistant is told once and may stand by it, because the person may have asked for it. The app says what changed and not who was right. Kani proves that the assistant hears of it before such a turn ends, or that the turn ends open. What the rule cannot see is a load or another number of the question that was made smaller.
