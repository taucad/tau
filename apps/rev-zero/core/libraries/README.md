# Libraries that come with the app

OpenSCAD models reach these with `include <BOSL2/std.scad>`. `build.rs` puts every `.scad` file here into the core. Each library's licence is in `core/licences`, which holds what the app has to show people.

| Library                                      | Version                                                    | Licence                                                                                             |
| -------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [BOSL2](https://github.com/BelfrySCAD/BOSL2) | 2.0.747, commit `afe82db884ee4409aa76ecfcfbbf54d446964af1` | BSD 2-Clause. Its convex hull comes from [scad-utils](https://github.com/openscad/scad-utils), MIT. |

This is the version OpenRSCAD runs its own checks on. Of the 1,618 examples in its comments, 403 were compared with desktop OpenSCAD 2021.01: 394 have the same volume and bounds. `ring_hook()` with a fillet is the one shape that fails, with an error.

## Left out of BOSL2

- `snap_pin()` and `snap_pin_socket()` in `joiners.scad`. They are under Creative Commons Attribution-ShareAlike, which forbids the copy protection that the App Store adds.
- `isosurface.scad`, whose tables were adapted from a page that gives no licence. Formula shapes have a kernel of their own (`.field`).
- Tests, tutorials, pictures and scripts.

## Adding or updating one

1. The licence must allow a closed store: MIT, BSD, Apache 2.0, zlib or CC0. Not GPL, LGPL, ShareAlike or NonCommercial. Read the comments in the files too, not only `LICENSE`.
2. Copy its `.scad` files into a folder with the name that models include it by, and its licence to `core/licences/<name>.txt`.
3. Build its own examples with `cargo run --release --example project` and compare their volume and bounds with desktop OpenSCAD. A library can parse and still come out wrong.

Left out so far:

| Library                         | Why                                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| MCAD, dotSCAD                   | LGPL                                                                                                                             |
| NopSCADlib, Gridfinity Extended | GPL                                                                                                                              |
| Getriebe (gears)                | NonCommercial                                                                                                                    |
| PolyGear                        | ShareAlike                                                                                                                       |
| Gridfinity Rebuilt              | MIT, but not proven right: its baseplate has 6 % less volume than in desktop OpenSCAD 2021.01, which cannot read its bins at all |
| Round-Anything                  | MIT and works, but BOSL2's roundings cover it                                                                                    |
| Catch'n'Hole                    | MIT, but it reads its sizes with `import()` as a function, which OpenRSCAD lacks                                                 |
