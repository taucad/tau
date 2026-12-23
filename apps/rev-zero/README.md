# Rev Zero

Say what you want to make. Rev Zero builds a 3D model you can turn, resize with sliders, stand on your desk through the camera and send to a printer.

It is a native app for iPhone and iPad (iOS 26 or later). Models are OpenSCAD underneath, evaluated on the device by [OpenRSCAD](https://github.com/taucad/openrscad) compiled to native code.

## Build it

You need a Mac with Xcode 26 or later, Rust and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
scripts/build-core.sh
xcodegen generate
open RevZero.xcodeproj
```

[AGENTS.md](AGENTS.md) has the working rules and [docs/charter.md](docs/charter.md) the decisions.
