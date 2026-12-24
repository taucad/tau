# Rev0

A native iPhone and iPad app that turns a spoken request into a 3D model. Read [the charter](docs/charter.md) for what was decided and why, and [the README](README.md) for commands.

These rules apply here only and win over the rest of the repository where they differ.

## How work is checked

- **No unit tests, of any kind.** A unit test is a second copy of the implementation that goes out of date. Do not add XCTest, Swift Testing, `#[test]`, snapshot suites or a test target.
- **Whatever needs testing is formally verified.** Write the rule as a pure function from a state and an event to a new state and an effect in `core/src/protocol.rs`. The app runs that function. Prove its properties with Kani in `core/proofs`, which includes the same file by path, so there is one source and no model to fall behind.
- Prove invariants by induction: they hold at the start, and one step from any state that satisfies them leads to another that does. Never narrow an assumption to make a proof pass, or delete one that fails.
- Use a TLA+ specification (`tools/formal`) only when a rule spans processes or devices, as syncing will.
- **The owner checks the app by hand before any production push or publication.** Nothing goes to the App Store, or to people outside the internal TestFlight group, without their word for that build.
- CI proves the rules, builds the app and photographs every screen. Look at the photographs before you call a change finished.

## Branches

`rev-zero` is this app's trunk. Work on a branch from it and open the pull request against it. Nothing from here goes to `main` yet.

## Performance and memory

The web version ran out of memory on phones. Treat growth as a defect.

- One project is open at a time. Closing it frees its engine, meshes, textures and tasks.
- Rebuild only what changed. Geometry is cached by structure in the core; the app asks for a mesh once and the core keeps no copy.
- Every cache has a byte budget from `memory_plan` and empties on a memory warning.
- Draw on demand. A model at rest uses no GPU. Anti-aliasing and depth textures are memoryless.
- Store every long-lived `Task` and cancel it. Hold `self` weakly in anything that outlives a call.
- No engine, file or image work on the main actor.

## Code

- Native only: no web view, JavaScript or WebAssembly. No third-party Swift package. A new Rust dependency needs a line in the charter.
- The core knows nothing about iOS, so it can move to other platforms. Keep Apple types out of `core/` and geometry out of `App/`.
- Swift 6 with complete concurrency checking and warnings as errors. Screens and state are on the main actor; the engine and the store are actors. No `@unchecked Sendable`.
- Never crash on purpose. Fail with an error that `message(for:)` can turn into a sentence a non-technical person understands.
- `scripts/lint.sh` enforces what a search can. An exception ends its line with `// lint: allow <reason>`.

## The assistant's feedback loop

- A tool that changes the model returns measurements, findings and, for a change of shape, a picture. Keep it one round trip.
- `core/src/inspect.rs` owns what counts as a finding. Each names the part, the place and the likely cause. `Broken` and `Doubtful` hold the turn open, so a new rule of that weight must be right nearly always; otherwise make it a note.
- When a turn may end is decided by `turn_step` and `turn_checked`, not by the instructions.
- Say when something was not checked. Never report it as sound.
- `--demo check` plays the loop on a model with a planted fault. CI keeps what the assistant was told and shown.

## Interface

- The name is written **Rev0**, with the digit and no space.
- Minimal. No file viewer, no code, no OpenSCAD words. `Naming` holds the plain ones.
- Every screen carries `AgentBar`. A new screen adds itself to `AppModel.screenDescription` and, if it has something to change, gives the assistant a tool that uses the same path as the person's tap.
- Use the system's control first, marked `// NATIVE:`. Mark our own `// CUSTOM:` with the reason.
- Colours and spacing come from `Theme`. Glass is for controls that float, never behind reading text.
- Touch targets are at least 44 points. Everything has an accessibility label and works in light, dark, large text and Reduce Motion.

## Updates

- The assistant's instructions, model and starters are in `content/pack.json`. Installed apps read it from the trunk, so **merging a change there releases it**. Raise `version` with every change. Raise `schema` only with an app that understands it.
- Apple allows no downloaded code. New app code reaches people through TestFlight and the App Store.
