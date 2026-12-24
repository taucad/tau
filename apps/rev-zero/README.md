# Rev0

Say what you want to make. Rev0 builds a 3D model you can turn, resize with sliders, stand on your desk through the camera and send to a printer.

It is a native app for iPhone and iPad (iOS 26 or later). Models are OpenSCAD underneath, evaluated on the device by [OpenRSCAD](https://github.com/taucad/openrscad) compiled to native code. The [BOSL2](https://github.com/BelfrySCAD/BOSL2) library [comes with it](core/libraries/README.md). An assembly is an OpenUSD file that puts several models together; [the heat exchanger](content/examples/heat-exchanger/heat-exchanger.usda) shows how, [the robot arm](content/examples/robot-arm/robot-arm.usda) has joints, and [the keepsake box](content/examples/keepsake-box/keepsake-box.usda) uses the ready materials. A finished circuit board, saved by tscircuit as `<name>.circuit.json`, opens the same way and can be a part of one.

## Build it

You need a Mac with Xcode 26 or later, Rust and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
scripts/build-core.sh
xcodegen generate
open RevZero.xcodeproj
```

## Commands

| Task                           | Command                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------- |
| Prove the rules                | `cd core/proofs && cargo kani`                                                   |
| Check the house rules          | `scripts/lint.sh`                                                                |
| Build the core for Xcode (Mac) | `scripts/build-core.sh`                                                          |
| Make the Xcode project (Mac)   | `xcodegen generate`                                                              |
| Photograph every screen (Mac)  | `scripts/screens.sh <RevZero.app> <folder>`                                      |
| Build a folder and watch it    | `cd core && cargo run --release --example project -- <folder> <entry> --watch`   |
| List the licences              | `scripts/licences.sh`, which `build-core.sh` runs                                |
| Prepare OpenCascade, Replicad  | `scripts/build-replicad.sh linux`, or `device` or `simulator`                    |
| Run Replicad models            | `cd core && cargo run --release -p rev-zero-replicad --example run -- <main.ts>` |

To try the assistant with a real model on a Mac, run `REV_ZERO_TRIAL_KEY=… scripts/trial.sh <RevZero.app> <folder>`. It costs money and stops at `REV_ZERO_TRIAL_DOLLARS`, 5 unless you say otherwise.

[AGENTS.md](AGENTS.md) has the working rules and [docs/charter.md](docs/charter.md) the decisions.
