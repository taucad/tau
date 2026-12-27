# Rev0

A native iPhone and iPad app that turns a spoken request into a 3D model. Read [the charter](docs/charter.md) for the decisions, [the design guide](DESIGN.md) before changing a screen or its words, and [the README](README.md) for commands.

These rules apply here only and win over the repository's.

## How work is checked

- **No unit tests, of any kind.** Do not add XCTest, Swift Testing, `#[test]`, snapshot suites or a test target.
- **Whatever needs testing is formally verified.** Write the rule as a pure function from a state and an event to a new state and an effect in `core/src/protocol/`, a file for each family. The app runs it. Prove it with Kani in `core/proofs`, which includes the same files.
- Prove invariants by induction: they hold at the start, and one step from any state that satisfies them leads to another that does. Never narrow an assumption to make a proof pass, or delete one that fails.
- TLA+ or Lean in `specs/` is for rules across processes or devices, or unbounded sets.
- **The owner checks the app by hand before any production push or publication.** Nothing goes to the App Store, or beyond the internal TestFlight group, without their word for that build.
- CI proves the rules, builds the app, photographs every screen and runs `App/App/Stress.swift`, which fails if memory keeps growing. Look at them before you call a change done.

## Branches

`rev-zero` is this app's trunk. Work on a branch from it and open the pull request against it. Nothing goes to `main` yet.

## Performance and memory

Growth is a defect.

- One project is open at a time. Closing it frees all it held.
- Rebuild only what changed. The core keeps no copy of a mesh. Every input of a build is in its key or its recorded reads.
- Every cache has a byte budget from `memory_plan` and empties on a memory warning.
- Draw on demand. A model at rest uses no GPU. Anti-aliasing and depth textures are memoryless.
- Store and cancel every long-lived `Task`. Hold `self` weakly in what outlives a call.
- No engine, file or image work on the main actor.

## Small models first

- Prefer System 1. Where a decision is enough (which of these, which way, is it true), `Decider` makes it on the device (D60, D165). A language model is for what must be designed, written or explained.
- The small model only decides; code reads the numbers and proved rules check the result. When unsure, ask the assistant. Show each change and let one tap undo it.

## Code

- Native only: no web view, JavaScript or WebAssembly. Only `core/replicad` may run model scripts, in JavaScriptCore; no public release has it before the licence question is answered (D24). No outside Swift package but MLX (D60). A new Rust dependency needs a line in the charter.
- Keep Apple types out of `core/`, which other platforms will use, and geometry out of `App/`.
- Swift 6 with complete concurrency checking and warnings as errors. Screens and state are on the main actor; the engine and the store are actors. No `@unchecked Sendable`.
- Never crash on purpose. Errors become plain sentences in `message(for:)`.
- `scripts/lint.sh` enforces what a search can. An exception ends its line with `// lint: allow <reason>`.

## Interface

- The name is **Rev0**.
- No file viewer, code or OpenSCAD words, except in the kernel list. `Naming` holds the plain ones.
- Every screen but a sheet has `AgentBar`. A new screen adds itself to `AppModel.screenDescription` and, if it has something to change, gives the assistant a tool that uses the same path as the person's tap.
- Use the system's control first, marked `// NATIVE:`. Mark our own `// CUSTOM:` with the reason.
- **What can be done to a message is in the menu that a long hold on it opens**, each action a word with a symbol (D215). Do not put a button, a row or a line of explanation under a message. Only an exceptional case may stand in the conversation itself, such as a question the work cannot go on without; say why in a `// CUSTOM:` comment.
- Colours and spacing come from `Theme`.
- Touch targets are at least 44 points. Everything has an accessibility label and works in light, dark, large text and Reduce Motion.

## Updates

- The assistant's instructions, model and starters are in `content/pack.json`. Installed apps read it from the trunk, so **merging a change there releases it**. Raise `version` with every change. Raise `schema` only with an app that understands it.
