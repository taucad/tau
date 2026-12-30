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

## D564: The checks are in the parts list and in the project's menu

A person looks at a part and wants to know if it is all right, so each row of the parts list ends with a sign, and a tap opens that part's checks. The row above them stands for the whole. The menu under the project's name has one entry, "Checks", with the count under it, and on a Mac it is in the View menu (⌘5). Nothing stands over the bar, because few people look at checks at every moment.

There is one page, `App/Verify/ChecksPage.swift`, for everything and for one part. It shows the parts in the order of their list and does not sort by what fails, because rows that change places while checks run cannot be tapped. "Only what does not pass" makes a long list short.

As long as nothing fills the list (`ChecksDesk.makeSource`), nobody sees any of this.

## D565: A sign speaks of the model on the screen, or says nothing

After a change it takes a moment until the list is worked out again. Until then the old list is about another model, so every sign turns to "comparing" and nothing can be done with a check. `verify_page.rs` proves that the sign for "passes" is only on what passes for the model on the screen, that a failure is never hidden by another sign, and that "all" is said only of what is complete.

Copies of a part share their checks, and a check that several parts share is counted and run once. Each sign has a shape of its own and words for VoiceOver, so nothing rests on its colour.

## D566: What can be done with one check

A long hold on a check, and its own page, offer what is possible now: show it on the model, share it, run it, stop it, set it aside or take it in again. A result goes on the model and into a report only when it is of the model on the screen. Old colours on a new shape would be a lie, and a report names the version it is of. An old result still shows its numbers, and says that they are from before the change.

A check with an answer is not run again, whoever asks (D553), so "Run again" is there only for one that is out of date.

## D567: Sharing a check makes a report

There is one way to share, which is a report of the project (`artifacts.md`). "Share" writes one from the result, with its pictures where its colours are kept, and opens it. From there it goes out as a PDF or as a link. A second tap on the same result opens the same report.
