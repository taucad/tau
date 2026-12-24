# Rev0

Say what you want to make. Rev0 builds a 3D model you can turn, resize with sliders, stand on your desk through the camera and send to a printer.

It is a native app for iPhone and iPad (iOS 26 or later). Models are OpenSCAD underneath, evaluated on the device by [OpenRSCAD](https://github.com/taucad/openrscad) compiled to native code.

## Build it

You need a Mac with Xcode 26 or later, Rust and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
scripts/build-core.sh
xcodegen generate
open RevZero.xcodeproj
```

## Commands

| Task                           | Command                                     |
| ------------------------------ | ------------------------------------------- |
| Prove the rules                | `cd core/proofs && cargo kani`              |
| Check the house rules          | `scripts/lint.sh`                           |
| Build the core for Xcode (Mac) | `scripts/build-core.sh`                     |
| Make the Xcode project (Mac)   | `xcodegen generate`                         |
| Prepare OpenCascade and Replicad | `scripts/build-replicad.sh <linux/device/simulator>` |
| Run Replicad models             | `cargo run --release -p rev-zero-replicad --example run -- <main.ts>` in `core` |
| Photograph every screen (Mac)  | `scripts/screens.sh <RevZero.app> <folder>` |

[AGENTS.md](AGENTS.md) has the working rules and [docs/charter.md](docs/charter.md) the decisions.
