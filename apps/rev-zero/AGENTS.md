# Rev0

A native iPhone and iPad app that turns a spoken request into a 3D model. Read [the charter](docs/charter.md) for decisions, [the design guide](DESIGN.md) before changing a screen or words, [the README](README.md) for commands.

These rules win over the repository's here.

## How work is checked

- **No unit tests, of any kind.** Do not add XCTest, Swift Testing, `#[test]`, snapshot suites or a test target.
- **Whatever needs testing is formally verified.** Write the rule as a pure function from a state and an event to a new state and an effect in `core/src/protocol/`, one file per family. The app runs it. Prove it with Kani in `core/proofs`, which includes the same files.
- Prove invariants by induction: they hold at the start, and every step from a state that satisfies them keeps them. Never narrow an assumption to make a proof pass, or delete one that fails.
- TLA+ or Lean in `specs/` is for rules across processes or devices, or unbounded sets.
- **The owner checks the app by hand before any production push or publication.** Nothing goes to the App Store, or beyond internal TestFlight, without their word for that build.
- CI proves the rules, builds the app, photographs every screen and runs `App/App/Stress.swift`, which fails if memory keeps growing. Look at them before calling it done.

## Branches

`rev-zero` is this app's trunk. Branch from it and open pull requests against it. Nothing goes to `main` yet.

## Performance and memory

Growth is a defect.

- Only the project on screen and those agents work in (`AgentSession.document`) are open. Closing frees all `ReadyScenes` does not keep.
- Rebuild only what changed. The core keeps no mesh copy. A build's inputs are all in its key or recorded reads.
- Caches have a byte budget from `memory_plan` and empty on a memory warning.
- A model at rest uses no GPU. Anti-aliasing and depth textures are memoryless.
- Store and cancel long-lived `Task`s. Hold `self` weakly in what outlives a call.
- No engine, file or image work on the main actor.

## Small models first

- Where a decision is enough (which of these, which way, is it true), `Decider` makes it on the device (D60, D165). A language model designs, writes and explains.
- The small model only decides; code reads the numbers and proved rules check the result. When unsure, ask the assistant. Show each change and let one tap undo it.

## Code

- Native only: no web view, JavaScript or WebAssembly. Only `core/replicad` may run model scripts, in JavaScriptCore; no public release has it before the licence question is answered (D24). No outside Swift package but MLX (D60). New Rust dependencies need a line in the charter.
- Keep Apple types out of `core/`, which other platforms use, and geometry out of `App/`.
- Swift 6, complete concurrency checking, warnings as errors. Screens and state are on the main actor; the engine and store are actors. No `@unchecked Sendable`.
- Never crash on purpose. Errors become plain sentences in `message(for:)`.
- `scripts/lint.sh` enforces what a search can. An exception ends its line with `// lint: allow <reason>`.

## Interface

- The name is **Rev0**.
- No file viewer, code or OpenSCAD words, except in the kernel list. `Naming` holds the plain ones.
- Every screen but a sheet has `AgentBar`. A new screen joins `AppModel.screenDescription` and, if it has something to change, gives the assistant a tool on the same path as the person's tap.
- Use the system's control first, marked `// NATIVE:`. Mark ours `// CUSTOM: why`.
- **Actions on a message go in its long-hold menu** (D215). No button, row or caption stands under it, unless the case is exceptional.
- **Where sessions share the work, the project's conversation has no sentences of the app's own** (D247), only marks, names, counts and clocks that can be tapped. `line_form` in the core decides, and a new line joins its table.
- [Never pick text styles](App/AGENTS.md). Spacing: `Theme`.
- Touch targets are at least 44 points, with an accessibility label, and work in light, dark, large text, Reduce Motion.

## Updates

- The assistant's instructions, model and starters are in `content/pack.json`. Installed apps read it from trunk, so **merging a change there releases it**. Raise `version` with every change, `schema` only with an app that understands it.
