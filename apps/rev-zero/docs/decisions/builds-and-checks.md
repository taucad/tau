# Decisions: builds and checks

## D105: A merge signs the archive its pull request built, when the files are the same

The merged files were built minutes before, and building them again took longer than everything else. Only this repository's own branches count, and only the head that was merged. The upload still waits for its own proofs. `scripts/kept.sh` holds the rules.

## D106: What was compiled is kept as a file of the run, named by what went into it

The shared cache belongs to all of Tau and drops an entry within the hour. The name holds everything that goes into the result, so a file is reused only when a new one would be the same.

## D107: Every family of rules has its own file, and its proofs a file of the same name

Several changes at once each added a rule to the end of one file, and every merge then waited for the next to be put right by hand.

## D108: Every specification is checked on every change with tlx, and TLC judges each one that changed

tlx is a checker in Rust that takes TLC's options and speaks its words. It checks all 24 models of syncing in 17 seconds, where TLC needs two and a half minutes, and found the same verdicts. It is young and does not know all of TLA+, so TLC checks a specification again whenever a file of it or a tool changed. A model that tlx cannot read is left to TLC, and a verdict that differs fails.
