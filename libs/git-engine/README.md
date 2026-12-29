# git-engine

Tau's Git storage, in parts that are used alone:

- `specs/lean`: the rules (`GitRules.lean`) and what they guarantee (`GitProofs.lean`).
- `rules`: the crate `tau-git-rules`, Rust generated from those rules.
- `core`: the crate `tau-git-engine`, Git's bytes written by hand: packs, deltas, trees, history, SHA-256 names.
  [Its own page](core/README.md).

## The rules

A rule is a pure function from facts to a decision: may this push move this branch, may this pack be deleted, what
does this device do now. The caller finds the facts and does what is decided. `GitProofs.lean` proves, for any
number of servers and with crashes, lost answers and sweeps in between, that a version a client was told is saved
stays saved with all it refers to (`saved_stays`), and that a device with nothing left to do has every edit in the cloud (`quiet_means_saved`).

A fetch may be answered from a manifest in memory when `mayAnswerHeld` allows it. `held_answer_is_whole` proves that the
client then has all it asked for, even if other servers have replaced that manifest many times. It takes as given that the
walk over history finds what it should, which is the same code for a fresh manifest. `recorded_removal_is_seen` proves that a
removed branch cannot be fetched any more once the API has recorded the removal.

`GitLinks.lean` proves that a link opens the version it names: any two who open it get the same files, whoever
answered them (`link_opens_one_version`), and what else is sent changes nothing (`link_opens_from_enough`). The walk it is
about is written by hand in `apps/libs/share` for the web and in Rev0's core.

`ArtifactProofs.lean` is about files that are shown to others. A new artifact is private, a link that was taken back
never opens again, whatever any number of servers does after that (`taken_back_stays_back`), and what a visitor gets
depends on nothing but the files that were published (`nothing_else_shows`).

What is trusted: that the callers report the facts truly, that storage's conditional write is one, that no two
contents share a SHA-256, and the 30 lines of `GitCode.lean` that print Rust. Those are tried, not proved: the crate's
test runs every rule on the inputs the model was run on and compares the answers.

To change a rule, edit `GitRules.lean`, then:

```sh
node tools/formal/src/cli.ts setup --tools lean    # once
node libs/git-engine/scripts/generate.ts           # writes the programs and the Rust
pnpm nx formal:lean git-engine                     # proofs, axioms, and the Rust is current
cargo test --manifest-path libs/git-engine/rules/Cargo.toml
node libs/git-engine/scripts/mutants.ts            # each planted mistake must break a proof, 4 minutes
```
