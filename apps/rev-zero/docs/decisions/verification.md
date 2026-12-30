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
