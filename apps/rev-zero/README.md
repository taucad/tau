# Rev0

Say what you want to make. Rev0 builds a 3D model you can turn, resize with sliders, stand on your desk through the camera and send to a printer.

It is a native app for iPhone and iPad (iOS 26 or later). A Mac with an Apple chip has an app of its own over the same screens and the same core (`Mac/`, scheme `RevZeroMac`), without the view through the camera. Models are OpenSCAD underneath, evaluated on the device by [OpenRSCAD](https://github.com/taucad/openrscad) compiled to native code. The [BOSL2](https://github.com/BelfrySCAD/BOSL2) library [comes with it](core/libraries/README.md). An assembly is an OpenUSD file that puts several models together; [the heat exchanger](content/examples/heat-exchanger/heat-exchanger.usda) shows how, [the robot arm](content/examples/robot-arm/robot-arm.usda) has joints, [the hand](content/examples/hand/hand.usda) is moved by its tendons and is written by `scripts/limbs.py`, [the kitchen scale](content/examples/kitchen-scale/kitchen-scale.usda) stands on a spring, [the block and tackle](content/examples/block-and-tackle/block-and-tackle.usda) lifts with a rope over pulleys, and [the keepsake box](content/examples/keepsake-box/keepsake-box.usda) uses the ready materials and [the lantern](content/examples/lantern/lantern.usda) mixes all four kinds of model. An exact model, with true fillets and STEP files, is a [Replicad](https://replicad.xyz) script in TypeScript, such as [the bearing block](content/examples/bearing-block/main.ts). A finished circuit board, saved by tscircuit as `<name>.circuit.json`, opens the same way and can be a part of one.

## Build it

You need a Mac with Xcode 26 or later, Rust, CMake, Ninja, Node and [XcodeGen](https://github.com/yonaskolb/XcodeGen). The first build compiles OpenCascade, which takes about half an hour, and MuJoCo, which takes a few minutes; later ones reuse them.

```sh
scripts/build-core.sh
xcodegen generate
open RevZero.xcodeproj
```

## Commands

| Task                              | Command                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------- |
| Prove the rules                   | `cd core/proofs && cargo kani`                                                   |
| Prove the live scene's core       | `scripts/scene.sh`                                                               |
| Prove the parts warehouse         | `scripts/warehouse.sh`                                                           |
| Write the index of the parts      | `scripts/warehouse-index.sh`                                                     |
| Write the table of screws         | `scripts/warehouse-check.sh --hardware`                                          |
| Write the training data           | `scripts/warehouse-training.sh <new folder>`                                     |
| Try the parts in a project        | `cd core && cargo run --release --example warehouse_store -- <empty folder>`     |
| Try the assistant's door to parts | `cd core && cargo run --release --example warehouse_door -- <empty folder>`      |
| Add parts of another project      | `cd core && cargo run --release --example warehouse_remote -- <empty folder>`    |
| Prove the rules of circuits       | `scripts/circuits.sh`                                                            |
| Check the specifications          | `scripts/specs.sh`, or `scripts/specs.sh fast` for every model in seconds        |
| Check the house rules             | `scripts/lint.sh`                                                                |
| Build the core for Xcode (Mac)    | `scripts/build-core.sh`                                                          |
| Make the Xcode project (Mac)      | `xcodegen generate`                                                              |
| Photograph the screens (Mac)      | `scripts/screens.sh <RevZero.app> <folder>`, and a part such as `text` for a few |
| Build a folder and watch it       | `cd core && cargo run --release --example project -- <folder> <entry> --watch`   |
| Say what a change would move      | `cd core && cargo run --release --example glide -- <folder> <name>=<from>:<to>`  |
| Write a model for MuJoCo          | `cd core && cargo run --release --example world -- <folder> <entry> <to>`        |
| Check physics against formulas    | `scripts/world.py`, with `pip install mujoco==4.2.0 usd-core`                    |
| Check the checks in USD           | `scripts/checks.py`, with `pip install usd-core`                                 |
| List the licences                 | `scripts/licences.sh`, which `build-core.sh` runs                                |
| Prepare OpenCascade, Replicad     | `scripts/build-replicad.sh linux`, or `device` or `simulator`                    |
| Prepare MuJoCo                    | `scripts/build-physics.sh linux`, or `device` or `simulator`                     |
| Measure the examples of physics   | `cd core && cargo run --release --features physics --example physics`            |
| Run the physics on its own        | `cd core && cargo run --release -p rev-zero-physics --example worlds`            |
| Write several models as one file  | `cd core && cargo run -r --example together -- <file> <folder>/<entry>...`       |
| Measure the quick decisions (Mac) | See [docs/decider.md](docs/decider.md)                                           |
| Measure the real things           | `cd core && cargo run --release --example things -- ../content/things`           |
| Run Replicad models               | `cd core && cargo run --release -p rev-zero-replicad --example run -- <main.ts>` |
| Check how sliders move surfaces   | `cd core && cargo run -rp rev-zero-replicad --example moves -- <main.ts>`        |

Each folder in `content/examples` holds a `thumbnail.png`, the picture on the page of examples. After changing an example or how models are drawn, take the new one from `samples/sample-<name>.png` in the `screens-long` artifact of the pull request's run, or in `screens-named` of a draft that names `samples`. That part of CI fails when an example has none.

### Drafts

A pull request takes every photograph, about 500 on 21 Macs, and all of Tau has 50. So open it as a draft while you still change things. A draft is proved and built, and one Mac photographs the views that a line of its description names, in light, dark and large text:

```text
Photographs: composer threads-draft
```

The names are those in `scripts/screens.sh`; a whole part, such as `room` or `work`, can stand there too. Mark it ready when you would merge it: that takes every photograph, and only then can it land. A later push takes them again only if it alters what the change does to the app.

`content/parts` holds the catalogue of parts, one folder for each, and `content/parts-pictures/<part>.png` is what the catalogue shows. The view `part-pictures` of `scripts/screens.sh` draws them (D750).

`content/things` holds the real things that can be put beside a model. [things.json](content/things/things.json) lists them with their published size, weight and where those are from, and `pictures/<id>.png` is what the page shows. The example `things` builds each and compares.

The icon and the wordmark come from the `rev0-logo` example in `libs/tau-examples` on `main`. Change the drawing there and write them again with its `generate-logo.ts --app <folder>`: the three `icon` pictures go to `AppIcon.appiconset`, the two `wordmark` files to `Wordmark.imageset`, and `layers/` to `Icon/AppIcon.icon/Assets`. `Icon/AppIcon.icon` is an Icon Composer document, which Xcode uses in place of the pictures, so that the Home Screen can draw the letters in front of their sides. The app is black and white: its one accent is `AccentColor`, and what is written on it is `OnAccent`.

[AGENTS.md](AGENTS.md) has the working rules and [docs/charter.md](docs/charter.md) the decisions.
