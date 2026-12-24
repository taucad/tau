# Trial: Replicad on native OpenCascade

Can TypeScript models run on the phone if JavaScript only describes them and native code makes the geometry? This runs seven of Tau's Replicad examples unchanged, in Apple's JavaScript engine, over OpenCascade compiled for the phone.

**It is not part of the app.** The app's rule against JavaScript stands ([AGENTS.md](../../AGENTS.md)). This stays on a working branch until the trial's result decides whether the rule changes.

| File        | What                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `bind.hpp`  | Turns C++ classes into JavaScript ones, through the engine's public C interface                           |
| `trial.cpp` | The part of OpenCascade the examples use, and a program that opens an engine, runs a script and closes it |
| `models.ts` | Runs each example three times and compares its volume with the one Tau's WebAssembly kernel makes         |
| `build.sh`  | Builds OpenCascade 8.0.2 and the trial for `linux`, `device` or `simulator`                               |
| `bundle.sh` | Bundles Replicad and the examples into one script                                                         |

On Linux it needs `libjavascriptcoregtk-4.1-dev`, `clang`, `cmake` and `ninja`:

```sh
./bundle.sh && ./build.sh linux
JSC_useJIT=0 build/linux/trial build/models.js        # interpreted only, as in an iPhone app
JSC_useJIT=0 build/linux/trial build/models.js '' 4   # open and close four times, to watch memory
```

## Not covered

- An endless loop in a script. The engine's own time limit is not public on iOS, so loops need a check inserted when the script is prepared.
- Models that use more of OpenCascade than these seven. They stop with `not bound:` and a name.
- STEP files, text and projections.
- OpenCascade is LGPL-2.1 with an exception, which needs a legal read before anything ships.
