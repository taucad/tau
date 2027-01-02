# computer-link

The rules and models for Rev0 using a linked computer: the person's own Mac, or a machine that Tau Cloud runs. The design and its reasons are in the charter, `docs/research/rev0-linked-computers-charter.md`, whose ids (`LC-D`, `LC-I`) the files here name.

**This is a draft for review. Nothing calls it.** No app, relay or connector code exists. The charter authorizes none before its owner approves it. The policy is models before code: these are the models.

| Folder            | What                                                                                                                                                                                                                                       | Run                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `rules/`          | One Rust crate without I/O or dependencies: each rule is a step from a state and an event to a new state. Proved with Kani 0.69.0, by induction over one step from any valid state. Each invariant has a planted mistake whose proof fails | `cd rules && cargo kani -j --output-format=terse`                                   |
| `specs/delivery/` | TLA+: commands, rows and calls over a relay that drops, repeats and reorders, with crashes on both sides (LC-I1 to LC-I6)                                                                                                                  | `node tools/formal/src/cli.ts check --tier pr --family delivery libs/computer-link` |
| `specs/pairing/`  | TLA+: pairing by a secret that works once, sessions, removal of a device, and a list that may be old (LC-I9 to LC-I12)                                                                                                                     | `… --family pairing …`                                                              |
| `specs/grants/`   | TLA+: offers, the ceiling, grants, approvals, the gate and the journal, with a hostile relay and agent (LC-I14 to LC-I19, LC-I38)                                                                                                          | `… --family grants …`                                                               |
| `specs/turn/`     | TLA+: a turn on a computer, who pays, pauses, Stop and the clock (LC-I22 to LC-I30, LC-I39)                                                                                                                                                | `… --family turn …`                                                                 |
| `specs/lease/`    | TLA+: the life of a cloud computer: grants, the lease, removal, the sign-in, metering (LC-I31 to LC-I35)                                                                                                                                   | `… --family lease …`                                                                |

Each family's `README.md` gives its bounds, what it takes as given and what it leaves out. `expected.json` records the verdict of every configuration. A configuration named `mistake-…` or `charter-…` switches one guard off and must break exactly the property it names: `charter-…` ones are faults that the models found in the first draft of the charter.

## What is not done

The rules were written after the models and the charter were corrected from them, and the proofs found more. Until these are closed, the rules and the models disagree in the places listed, and the charter's text is the authority:

- `specs/grants`: `Stop` before the journal line, `SeeGone` for work that ended by itself, and a grant that covers only the kind of effect shown, are in `rules/src/gate.rs` and not yet in the model.
- `specs/lease`: the model is of one person and one project. The charter and `rules/src/lease.rs` have one computer for each person.
- `specs/pairing`: the model takes only a list with a higher number. With a direct fetch an unchanged list must renew its age, as `rules/src/devices.rs` does.
- `specs/delivery`: a command's number among its device's commands, a command sent as ended, and a restored disk (LC-I36) are in `rules/src/log.rs` and not in the model.
- The nightly configurations are recorded in each `expected.json` and are not yet wired into the nightly job.
- No trace ties a rule to its model yet: they share names and guards. Recorded runs replayed against the models come with the first code (LC-W5).
- That the handshake keeps its secrets is taken as given everywhere here (LC-W19).
