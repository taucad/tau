# Rev0

A native iPhone and iPad app that turns a spoken request into a 3D model. Read [the charter](docs/charter.md) for decisions, [the design guide](DESIGN.md) before changing a screen or words, [the README](README.md) for commands.

These win over the repository's.

## How work is checked

- **No unit tests, of any kind.** Add no XCTest, Swift Testing, `#[test]` or snapshot suites.
- **Whatever is decided is formally verified.** Write the rule as a pure function from a state and an event to a new state and an effect in `core/src/protocol/`, one file per family. The app runs it. Prove it with Kani in `core/proofs`.
- Prove invariants by induction. Never narrow an assumption to make a proof pass, or delete one that fails.
- In `specs/`, TLA+ is for rules across processes or devices, Lean for unbounded ones. [Which fits](../../docs/policy/formal-verification-policy.md#what-is-proved).
- **The owner checks the app by hand before any production push or publication.** Nothing goes to the App Store, or beyond internal TestFlight, without their word for that build.
- CI proves the rules, builds, photographs every screen ([drafts](README.md#drafts): what you name) and runs `Stress.swift`, which fails if memory grows. Look first.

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

- Where a decision is enough (which one, which way, is it true), `Decider` makes it on the device (D60). A language model designs, writes and explains.
- The small model only decides; code reads the numbers and proved rules check the result. When unsure, ask the assistant. Show each change; one tap undoes it.

## Code

- Native only: no web view, JavaScript or WebAssembly. Only `core/replicad` may run scripts, in JavaScriptCore: circuits (D970) and models (in no public release until its licence is settled, D24). No outside Swift package but MLX (D60). New Rust dependencies need a line in the charter.
- **Every decision is made in `core/`, and proved** (D300). `App/` draws facts, passes on taps and carries out effects. No platform's types in `core/`, no geometry in `App/`.
- Swift 6, complete checking, warnings as errors. Screens and state are on the main actor, engine and store are actors. No `@unchecked Sendable`.
- Never crash on purpose. Errors become plain sentences in `message(for:)`.
- `scripts/lint.sh` enforces what a search can. An exception ends its line with `// lint: allow <reason>`.

## Interface

- The name is **Rev0**.
- No file viewer, code or OpenSCAD words, except in the kernel list. `names.rs` holds the plain ones.
- Every screen but a sheet has `AgentBar`. A new screen joins `AppModel.screenDescription` and, if it has something to change, gives the assistant a tool on the same path as the person's tap.
- **What stands beside something else is a column with one row of its own** ([Columns](DESIGN.md#columns)). Its row is in `top_rows.rs`, with proofs, before it has a view.
- Use the system's control first (`// NATIVE:`). Mark ours `// CUSTOM: why`.
- **Actions on a message go in its long-hold menu** (D215). Nothing stands under it.
- The app adds signs, not prose, where sessions share the work (D247).
- [Never pick text styles](App/AGENTS.md). Spacing: `Theme`.
- Touch targets are 44 points or more, with an accessibility label, and work in light, dark, large text, Reduce Motion.

## Updates

- The assistant's instructions, model and starters are in `content/pack.json`. Installed apps read it from trunk, so **merging a change there releases it**. Raise `version` with every change, `schema` only with an app that understands it.
