# Scene specifications: where they stand

`specs/scene` (three TLA+ models) and `specs/scene-lean` (Lean proofs and an oracle) specify a design for one live Rev0 scene: its history, Undo and Redo, changes proposed by agents, least rebuilding, and what is drawn while shapes are built. This note says how far the work got. The [guide](README.md) lists every property and every mistake a run catches.

## State

- **A proposal, not an accepted design.** It is under independent adversarial review, in rounds, and no round has closed. Until one finds no defect, nothing here is settled.
- No app code implements any of it, and nothing in the app depends on these folders.
- This branch is ahead of the `rev-zero` trunk by these two folders only. Its commits carry `[skip ci]`, so the job "Proofs" has not run on them. `scripts/specs.sh quick` and `scripts/specs.sh wide` were run by hand on these files.

## What is decided, and why

| Rule                                                                                                                                                                   | Why                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A scene is one set of content-addressed events that only grows, and everything shown is a function of the set. Order is depth, then address, with no clock             | Undo, merging, alternatives and sharing between devices become one problem, and merging is a union          |
| Undo and Redo are marks that count                                                                                                                                     | Two presses for the same change must not cancel each other                                                  |
| Going back to a version, and taking an alternative into another view, are one change each. A register nobody wrote reads as unset                                      | Undo then takes back the last step, whatever it was                                                         |
| Agents propose and the device decides in one step. A proposal is refused only if its author may not write there, the view is closed, or a register it read has changed | Refusing on any change starves agents; never refusing lets a change land on a value its author did not see  |
| What an agent may do is a table of rights that the device reads at the moment it decides                                                                               | An agent that is stopped while its proposal waits must change nothing more                                  |
| Taking an alternative in with care is refused when the target moved away from what the alternative wrote or read, and the one change keeps what the alternative read   | A result worked out from a value that has since changed must not be taken in silently, at any depth         |
| Every event names the view it landed in                                                                                                                                | What a view shows is then worked out from the events a device holds, and views need no merging of their own |
| One store of build results for every version and view, named by what a task read                                                                                       | It makes "least work" provable and lets alternatives share their builds                                     |
| A lane for each item, no queue of builds, and a camera of its own for every picture, which does not turn or morph while the picture is awaited                         | A picture must depend only on its version and its camera                                                    |

## What is machine-checked, and what is only stated

Machine-checked on these files:

- Lean 4.34.1, the language's own library only: 216 theorems (`Scene` 121, `SceneSaved` 12, `SceneBuild` 46, `SceneReconcile` 18, `SceneMachine` 19), no `sorry`, axioms within `propext`, `Quot.sound` and `Classical.choice`, and three oracle traces equal to their recorded output.
- TLC: all 55 configurations give the verdict in `expected.json`. The 26 design runs pass, and each of the 29 mistake runs fails exactly the property named for it.

Checked only within small bounds, by TLC: two devices, two registers and up to 8 events; one person, up to three agents and up to three views; one screen, one camera, two items and two shapes.

Only stated:

- That the Lean definitions and the TLA+ models describe the same rules. Each rule is written by hand in both.
- Time, memory and heat on a device, that a kernel gives the same result for the same inputs, and that every writing tool names what it read.
- Drafts while dragging or typing, saving, landmarks and the log of pictures. They have no model.
- That code will match the proofs. The plan is to replay `SceneOracle.lean`'s traces against the Rust core and to prove each rule on one device with Kani. Neither exists.

## Next

1. Have the design attacked by independent reviewers, correct what they find, and repeat until a round finds no defect.
2. Only then merge these folders into the trunk, without this note, and start the code.
