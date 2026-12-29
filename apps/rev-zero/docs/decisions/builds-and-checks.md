# Decisions: builds and checks

## D105: A merge signs the archive its pull request built, when the files are the same

The merged files were built minutes before, and building them again took longer than everything else. Only this repository's own branches count, and only the head that was merged. The upload still waits for its own proofs. `scripts/kept.sh` holds the rules.

## D106: What was compiled is kept as a file of the run, named by what went into it

The shared cache belongs to all of Tau and drops an entry within the hour. The name holds everything that goes into the result, so a file is reused only when a new one would be the same. The trunk fetches what a merged change kept and does not keep it a second time, so a new change takes files from the runs of merged changes as well as from the trunk's own.

## D107: Every family of rules has its own file, and its proofs a file of the same name

Several changes at once each added a rule to the end of one file, and every merge then waited for the next to be put right by hand.

## D108: A change to a specification has them all checked with tlx, and TLC judges them again

tlx is a checker in Rust that takes TLC's options and speaks its words. It checks all 24 models of syncing in 17 seconds, where TLC needs two and a half minutes, and found the same verdicts. It is young and does not know all of TLA+, so TLC checks the specifications again whenever a file of them or a tool changed, before the change can land. A change that touches none of them checks none: they passed when they landed, and the models of the live scene alone take four minutes. TLC needs twenty minutes for those, so neither the queue nor the trunk asks it again: it had its say in the pull request that changed them. A model that tlx cannot read is left to TLC, and a verdict that differs fails.

## D109: Changes land through a merge queue, and the build it checked is the one uploaded

The trunk takes a change only through GitHub's merge queue. A pull request is photographed in full; the queue then puts it on top of the changes ahead of it, proves and builds that exact commit, and lands it when the checks pass. So nobody has to agree on an order, a change need not be brought up to date and checked again because another landed first, and two changes that are good apart but not together do not both land. What the queue built is what goes to TestFlight. When the files are exactly the ones the pull request built and photographed, the queue does not build them again. Neither the queue nor the trunk takes photographs: with many changes at once those Macs are what every pull request waits for, and the next pull request photographs the trunk together with its own change. A change to documents, specifications or proofs alone uses no Mac.

A draft cannot land, so it takes only the photographs its description names ([README](../../README.md#drafts)). Marking it ready starts the full run. A draft's answer has another name than the one the ruleset waits for. A push after which the change still does the same to the app, as when it only takes in the trunk or settles a conflict in a document, takes none again: a notice of its run links the earlier ones. That is what the queue does too when it puts a photographed change on a newer trunk. On 28 December 2026 three tenths of all Mac time went into full sets that a newer push replaced.

Macs go to whoever asked first, so on 29 December 2026 the merge queue stood behind the photographs of a dozen changes: nothing landed for hours, and one change was dropped because its run had no Mac within the queue's 60 minutes. Now the full sets wait in a line of their own (job "Turn for the Macs"), and the next goes on when at most five jobs wait for a Mac. A draft's one Mac waits for nobody.

Every picture has a start of the app of its own. Turning the running app dark for a second picture was tried: it saved 3 % of the Macs' time, and on a slow Mac two of 51 dark pictures were taken before the screen had turned.

The ruleset requires one answer, `Rev0 checks`, together with Tau's own `Validate workspace` and `Run affected tasks`. Two changes to the same lines still conflict, and the later one has to be brought up to date by hand.
