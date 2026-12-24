# Rev0 charter

## What it is

A phone app in which the main action is to say what you want. An assistant writes a parametric model, the phone builds it, and the person adjusts it with sliders, a tree of its parts, or another sentence. It is for people who have never opened a CAD program and for those who use one every day.

## Decisions

| #   | Decision                                                                                                           | Why                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Native Swift and SwiftUI, with a portable Rust core                                                                | The web app runs out of memory in mobile browsers. A native core has no WebAssembly heap, no worker copies and no tab limit.                                                                                                                                                    |
| D2  | OpenSCAD first, through OpenRSCAD, compiled natively                                                               | It is Rust from parser to booleans, so it links straight into an app. Other languages and exact solids come later, behind the same core interface.                                                                                                                              |
| D3  | The model is split into parts at its top-level unions                                                              | A change rebuilds only the parts it touches. Moving, recolouring or repeating a part needs no geometry at all.                                                                                                                                                                  |
| D4  | Meshes are handed over, not copied                                                                                 | Each triangle exists once, in a buffer the CPU and GPU share.                                                                                                                                                                                                                   |
| D5  | Parameters are overrides on the model's text                                                                       | One map of names to values, with nothing to reconcile. The web app's separate parameter ledger caused races.                                                                                                                                                                    |
| D6  | The assistant runs on the device and calls Tau's model gateway                                                     | No new server. Tools use the same code as the person's own taps, so undo covers both.                                                                                                                                                                                           |
| D7  | Each request sends the current model and earlier turns as plain words                                              | The assistant cannot edit from a stale copy, and long conversations stay cheap. An edit prepared against an older revision is refused with the new text.                                                                                                                        |
| D8  | Projects are folders on the device: `project.json`, `main.scad`, a thumbnail                                       | The same folder can become a Git repository when syncing arrives.                                                                                                                                                                                                               |
| D9  | Sign-in is Tau's existing OAuth flow for native apps                                                               | The API accepts only a loopback redirect, so a listener on the phone passes the answer to the app's own scheme. It uses Tau Desktop's client until the API has one for this app.                                                                                                |
| D10 | Speech is recognised on the device                                                                                 | It is private, free and fast, and works through the same bar on every screen.                                                                                                                                                                                                   |
| D11 | Metal for the viewer, RealityKit for the room                                                                      | SceneKit is deprecated. RealityKit has no crisp feature edges and always redraws.                                                                                                                                                                                               |
| D12 | Content updates over the air, code updates through TestFlight and the App Store                                    | Apple allows downloaded data and forbids downloaded native code.                                                                                                                                                                                                                |
| D13 | No unit tests; formal verification and the owner's own check                                                       | See [AGENTS.md](../AGENTS.md).                                                                                                                                                                                                                                                  |
| D14 | One engine, many kernels: a kernel plans, the engine builds                                                        | A kernel runs the model's program and names each shape it would make. The engine makes only the shapes it does not have. Reuse, storage and stopping are written once for every modelling language, and one plan can mix kernels.                                               |
| D15 | Shapes are named by SHA-256, with the `sha2` crate                                                                 | A name must be the same on every launch and device, and two shapes must never share one. Rust's own hasher promises neither.                                                                                                                                                    |
| D16 | Finished geometry is kept on disk by the engine, one file for each shape, named by its key                         | A file can be unused but never out of date. An unchanged model opens without running its program or any geometry. It is outside Caches, which the system may empty, and outside backups. Written only when idle.                                                                |
| D17 | A saved build lists what it read, and is used only while all of it is the same                                     | One comparison of digests replaces parsing, planning and building. Undo and reopening take the same path as an edit.                                                                                                                                                            |
| D18 | Long booleans are folded in groups chosen by their operands, with the `manifold-rust` crate OpenRSCAD already uses | Changing one feature of a large body redoes only the steps it takes part in. The result never depends on earlier edits.                                                                                                                                                         |
| D19 | The app measures every change, shows the assistant a picture and decides when a turn may end                       | Instructions alone do not make a model check its work, and it approves of its own pictures. See [Tau Brain: Rev0 assistant feedback loop](https://github.com/taucad/tau-brain/blob/main/research/rev0-agent-feedback-loop-blueprint.md).                                        |
| D20 | An assembly is an OpenUSD file in its readable form, `.usda`, that points straight at model files                  | The assistant can write it, Apple's tools and other CAD programs know the format, and nothing has to be exported first. A file such as `core.scad` appears to USD as a small layer made on the spot, with its parameters as attributes, so variants and overrides work on them. |
| D21 | USD is read and written with the `openusd` and `openusd-schemas` crates                                            | They compose USD in Rust on every platform. Pixar's library is a large C++ build, and Apple's USDKit needs iOS 27 and exists only there.                                                                                                                                        |
| D22 | Lattices and other formula shapes are a kernel of their own, in `.field` files                                     | A gyroid is one line as a formula and thousands of booleans as solids. The language is OpenSCAD's expressions, so sizes are shared with `.scad` files.                                                                                                                          |
| D23 | An assembly's sliders are the values its own file sets on its parts, and its variants                              | The author decides what matters by writing it down. Everything else stays with the part.                                                                                                                                                                                        |
| D24 | Replicad runs through Apple's own JavaScriptCore over native OpenCascade 8, as an optional kernel | It brings exact solids, fillets and the TypeScript models people already write. JavaScript only describes the model; the geometry is native. Allowed for this kernel alone, as a working choice the owner has not yet confirmed and that is easy to reverse. The app is built without `--features replicad` until the owner has tried it. It adds the `oxc` crate, which reads TypeScript, and `cc` and `pkg-config` to build the bindings. |

## What came from Tau

|                 |                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Reused**      | OpenRSCAD's parser, evaluator, geometry cache and mesh kernel. The API: accounts, billing and the model gateway. The lessons in the assistant's instructions. The brand.                   |
| **Built new**   | The part split and incremental host, the parameter tree, the renderer, the room, voice, the assistant's loop and tools, project storage.                                                   |
| **Left behind** | The browser runtime, workers and WebAssembly. The file tree, editor and tabs. Multiple kernels and the bundler. The viewer's scene graph. The TypeScript agent host. The parameter ledger. |

## Rules that are proved

`core/src/protocol.rs` holds them and `core/proofs` proves them.

- What is on screen never goes back to an older build, one build runs at a time, and it is always the newest one wanted.
- When edits stop, at most two more builds settle the screen.
- A refresh token is never sent twice, signing out is final, and an answer to an earlier sign-in cannot disturb a later one.
- Every request to the assistant ends, and stop always wins.
- A request never ends quietly on a model that changed since it was measured, that is broken, or that differs from what the assistant meant without it having been told. Findings go back at most three times; then the person is told.
- An edit made against an older model never lands.
- The caches leave at least half of the available memory free.
- A saved build is written only after every shape it names, and saving always ends.
- Stored geometry stays within a tenth of the disk that is free, and 1 GiB.
- A damaged geometry file is refused without a crash.
- A plan that is used again is the plan its program would give now, whichever files changed, appeared or went (`core/src/reuse.rs`).
- The surface of a formula shape has no hole between any two cubes of the grid it is measured on (`core/src/cubes.rs`).

## The assistant's feedback loop

- A tool that changes the model returns measurements, findings and, for a change of shape, a picture. Keep it one round trip.
- `core/src/inspect.rs` owns what counts as a finding. Each names the part, the place and the likely cause. `Broken` and `Doubtful` hold the turn open, so a new rule of that weight must be right nearly always; otherwise make it a note.
- When a turn may end is decided by `turn_step` and `turn_checked`, not by the instructions.
- Say when something was not checked. Never report it as sound.
- `--demo check` plays the loop on a model with a planted fault. CI keeps what the assistant was told and shown.

## Known limits

- A project can hold several files, but only the examples do so far. The assistant writes one file, so it cannot build an assembly yet, and OpenSCAD libraries such as BOSL2 are not available.
- The app shows one flat colour for each part of an assembly. The whole material, in UsdPreviewSurface and MaterialX, is kept in a USDZ. Textures are not shown.
- USD does not convert between layers with different units. The app warns and does not correct it.
- Newer edits wait for the build that is running and then skip straight to the last one, so a slider always shows progress. Closing a project stops the build, part-way through a boolean too.
- The last cut of a large body is one step and always runs again. The first change to a part after reopening builds that part whole.
- Deleting a project leaves its stored geometry until the space is needed. It holds shapes and the model's own messages, and no name.
- Sign-in shows “Tau Desktop” as the app's name (D9).
- The App Store asks apps that offer Google or GitHub sign-in to offer Sign in with Apple as well. TestFlight's internal group does not need it.
- The check does not try the sliders of a model that takes over 1.2 seconds to build, and does not measure one above 400,000 triangles. The assistant is told in both cases.
- The check compares whole size and the number of separate bodies with what the assistant said it expected. It knows nothing of strength, wall thickness or whether the shape is what the person had in mind.

## Next

1. Git-based syncing between devices, specified in TLA+ before it is written.
2. Libraries on the device.
3. Exact solids, as another kernel (D14).
4. The assistant writes assemblies and formula shapes.
5. Android, on the same core.
