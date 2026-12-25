# Rev0

A native iPhone and iPad app that turns a spoken request into a 3D model. Read [the charter](docs/charter.md) for the decisions, [the design guide](DESIGN.md) before changing a screen or its words, and [the README](README.md) for commands.

These rules apply here only and win over the repository's.

## How work is checked

- **No unit tests, of any kind.** They are a second copy of the code. Do not add XCTest, Swift Testing, `#[test]`, snapshot suites or a test target.
- **Whatever needs testing is formally verified.** Write the rule as a pure function from a state and an event to a new state and an effect in `core/src/protocol.rs`. The app runs that function. Prove its properties with Kani in `core/proofs`, which includes the same file by path.
- Prove invariants by induction: they hold at the start, and one step from any state that satisfies them leads to another that does. Never narrow an assumption to make a proof pass, or delete one that fails.
- Use a TLA+ specification (`tools/formal`) only when a rule spans processes or devices.
- **The owner checks the app by hand before any production push or publication.** Nothing goes to the App Store, or to people outside the internal TestFlight group, without their word for that build.
- CI proves the rules, builds the app, photographs every screen and runs `App/App/Stress.swift`, which fails if memory keeps growing. Look at the photographs before you call a change done.

## Branches

`rev-zero` is this app's trunk. Work on a branch from it and open the pull request against it. Nothing goes to `main` yet.

Merge a pull request as soon as its own checks are green, and do not hold it for another's build. A merge never cancels a TestFlight upload: one runs at a time, and the next carries every merge that arrived meanwhile. The merged trunk is built and photographed again afterwards; if that fails, fix it forward at once.

## Performance and memory

The web version ran out of memory. Growth is a defect.

- One project is open at a time. Closing it frees its engine, meshes, textures and tasks.
- Rebuild only what changed. The core caches geometry by structure and keeps no copy of a mesh. Every input of a build is in its key or its recorded reads.
- Every cache has a byte budget from `memory_plan` and empties on a memory warning.
- Draw on demand. A model at rest uses no GPU. Anti-aliasing and depth textures are memoryless.
- Store every long-lived `Task` and cancel it. Hold `self` weakly in anything that outlives a call.
- No engine, file or image work on the main actor.

## Code

- Native only: no web view, JavaScript or WebAssembly. Only `core/replicad` may run model scripts, in JavaScriptCore; no public release has it before the licence question is answered (D24). No third-party Swift package. A new Rust dependency needs a line in the charter.
- The core knows nothing about iOS, so it can move to other platforms. Keep Apple types out of `core/` and geometry out of `App/`.
- Swift 6 with complete concurrency checking and warnings as errors. Screens and state are on the main actor; the engine and the store are actors. No `@unchecked Sendable`.
- Never crash on purpose. Fail with an error that `message(for:)` turns into a sentence anyone understands.
- `scripts/lint.sh` enforces what a search can. An exception ends its line with `// lint: allow <reason>`.

## Interface

- The name is written **Rev0**, with no space.
- Minimal. No file viewer, no code, no OpenSCAD words. `Naming` holds the plain ones.
- Every screen carries `AgentBar`. A new screen adds itself to `AppModel.screenDescription` and, if it has something to change, gives the assistant a tool that uses the same path as the person's tap.
- Use the system's control first, marked `// NATIVE:`. Mark our own `// CUSTOM:` with the reason.
- Colours and spacing come from `Theme`. Glass is for controls that float, never behind reading text.
- Touch targets are at least 44 points. Everything has an accessibility label and works in light, dark, large text and Reduce Motion.

## Updates

- The assistant's instructions, model and starters are in `content/pack.json`. Installed apps read it from the trunk, so **merging a change there releases it**. Raise `version` with every change. Raise `schema` only with an app that understands it.
- Apple allows no downloaded code. App code comes through TestFlight and the App Store.
