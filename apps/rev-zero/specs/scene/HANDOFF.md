# Scene specifications: where they stand

`specs/scene` (three TLA+ models) and `specs/scene-lean` (Lean proofs and an oracle) specify a design for one live Rev0 scene: its history, Undo and Redo, changes proposed by agents, least rebuilding, and what is drawn while shapes are built. This note says how far the work got. The [guide](README.md) lists every property and every mistake a run catches.

## State

- **A proposal, not an accepted design.** An independent adversarial review was planned and has not taken place. Nothing here has been examined by anyone but its author.
- No app code implements any of it, and nothing in the app depends on these folders.
- This branch is one commit on the `rev-zero` trunk. The commit carries `[skip ci]`, so the job "Proofs" has not run on it.

## What is decided, and why

| Rule                                                                                                                                                                   | Why                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A scene is one set of content-addressed events that only grows, and everything shown is a function of the set. Order is depth, then address, with no clock             | Undo, merging, alternatives and sharing between devices become one problem, and merging is a union         |
| Undo and Redo are marks that count                                                                                                                                     | Two presses for the same change must not cancel each other                                                 |
| Going back to a version, and taking an alternative into the main scene, are one change each. A register nobody wrote reads as unset                                    | Undo then takes back the last step, whatever it was                                                        |
| Agents propose and the device decides in one step. A proposal is refused only if its author may not write there, the view is closed, or a register it read has changed | Refusing on any change starves agents; never refusing lets a change land on a value its author did not see |
| Taking an alternative in with care is refused when the main scene moved away from what the alternative wrote or read                                                   | A result worked out from a value that has since changed must not be taken in silently                      |
| One store of build results for every version and view, named by what a task read                                                                                       | It makes "least work" provable and lets alternatives share their builds                                    |
| A lane for each item, no queue of builds, and a camera of its own for every picture, which does not turn while the picture is awaited                                  | A picture must depend only on its version and its camera                                                   |

The last three rules about going back, care and cameras replaced earlier ones late in the work. The earlier rules are kept as the runs `mistake-go-back-by-mark`, `mistake-adopt-ignores-reads` and `mistake-camera-turns`.

## What is machine-checked, and what is only stated

Machine-checked on these files:

- Lean 4.34.1, the language's own library only: 201 theorems (`Scene` 106, `SceneSaved` 12, `SceneBuild` 46, `SceneReconcile` 18, `SceneMachine` 19), no `sorry`, axioms within `propext`, `Quot.sound` and `Classical.choice`, and three oracle traces equal to their recorded output.
- TLC: all 47 configurations give the verdict in `expected.json`. The 22 design runs pass, and each of the 25 mistake runs fails exactly the property named for it.
- `scripts/specs.sh quick` passed with these files before the branch was moved onto the current trunk. `scripts/specs.sh wide` was not run on the final files: its six large runs passed only when TLC was called directly.

Checked only within small bounds, by TLC: two devices, two registers and up to 8 events; one person, up to three agents and up to three views; one screen, one camera, two items and two shapes. That care covers what an alternative read is checked only here; the Lean theorem speaks of what it wrote.

Only stated:

- That the Lean definitions and the TLA+ models describe the same rules. Each rule is written by hand in both.
- Time, memory and heat on a device, that a kernel gives the same result for the same inputs, and that every writing tool names what it read.
- Drafts while dragging or typing, saving, landmarks and the log of pictures. They have no model.
- That code will match the proofs. The plan is to replay `SceneOracle.lean`'s traces against the Rust core and to prove each rule on one device with Kani. Neither exists.

## Next

1. Run `scripts/specs.sh wide` on these files.
2. Have the design attacked by independent reviewers, correct what they find, and repeat until a round finds no defect.
3. Only then merge these folders into the trunk and start the code.
