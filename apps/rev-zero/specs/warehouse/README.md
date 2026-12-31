# A project keeps the parts it added

A project can hold parts from the app's library, and a part can need others: a board needs the radio chip on it. The library moves on with every update of the app. This is what a project builds then, in two places that change it and meet again. The two places are two devices of one person, or a project and an idea beside it. It covers what Kani cannot see: an app that is updated between two changes, a second device, and a copy that somebody damaged. The rules of one change belong in `core/src/protocol/part_plan.rs`, `part_lock.rs` and `part_meet.rs`, which have the rule for one line of the lock file so far. The decisions are in [warehouse.md](../../docs/decisions/warehouse.md).

`WarehouseDevices.tla` holds the design that is taken and those that are not, so that a run tells them apart and not an argument. It has three packages of a library (a board, its chip and a bolt), the person's own copy of the board, two versions, two places, one need, and a scene that places what the project holds and takes it away.

## Run it

```sh
scripts/specs.sh         # everything
scripts/specs.sh fast    # every model with the fast checker
scripts/specs.sh quick   # the short runs: mistakes, states that have to be reached, and the smaller runs of the design
```

`expected.json` records the verdict of every configuration. The model is worked out elsewhere and taken over with `scripts/warehouse_specs.py <folder>`, so change it there.

## What holds

| Property              | In plain words                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Closed`              | Whatever a package of the project needs is in the project too, at the version needed, in each place, at every moment |
| `WholeBuilds`         | A project builds each package at the version it added, whatever the library has become                               |
| `NeverOther`          | What is built is the version that was added, or nothing                                                              |
| `NothingStray`        | A project's folder holds nothing that the lock file does not name                                                    |
| `UsedIsHeld`          | Whatever is placed in the scene is a package that the project holds, also after two places met                       |
| `OnlyAsked`           | A change moves no package that the project had and that was not asked for                                            |
| `NeverBack`           | A change never moves a package back to an older version, also when one device has an older app                       |
| `LibraryMovesNothing` | An update of the app changes no build of any project                                                                 |
| `OwnStays`            | A part that somebody made their own stays when two places meet, and when what it needs is updated                    |

Each run of the design checks the first eight, and `design-meet` the last as well. All of them add, update and drop packages while the library moves on. What else happens differs:

| Configuration       | What else happens                                                              |
| ------------------- | ------------------------------------------------------------------------------ |
| `design-spoil`      | Copies are damaged and put back                                                |
| `design-undo`       | A change is undone, a part is made their own, and bolts are placed and removed |
| `design-scene`      | The two places meet, and every package is placed and removed. One version only |
| `design-meet`       | The two places meet, and a part is made their own                              |
| `design-meet-scene` | The two places meet, and chips are placed and removed, with two versions       |
| `design-apps`       | The two places meet, and each device has its own version of the app            |
| `design-meet-spoil` | The two places meet, and copies are damaged                                    |

The last three run only at night.

## Designs that are not taken

| Configuration               | The design                                     | What goes wrong                                                     |
| --------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| `mistake-pinned`            | Name the version, and read it from the library | The library has moved on, and the project does not build            |
| `mistake-floating-other`    | Name the package only, and read the newest     | Something else is built than was added                              |
| `mistake-floating-moves`    | The same                                       | An update of the app changes a finished model                       |
| `mistake-naive-add`         | Add only what was asked for                    | The board is there and its chip is not                              |
| `mistake-naive-update`      | Move whatever a need says                      | A package changes that nobody asked for                             |
| `mistake-naive-update-back` | The same                                       | A newer chip is replaced by an older one                            |
| `mistake-naive-older`       | Let an app write whatever its library has      | The device with the older app takes back what the other updated     |
| `mistake-naive-meet`        | Two places meet package by package             | The board comes from one and an unfitting chip from the other       |
| `mistake-blind-meet`        | Two places meet without a look at the scene    | A bolt that one placed is dropped, because the other had dropped it |
| `mistake-own-pinned`        | Give the person's own part a pin too           | It is lost when two places meet                                     |
| `mistake-own-freezes`       | The same                                       | The chip that it needs can never be updated                         |

`mistake-own-freezes` is the one mistake that is expected to pass: what it checks is that the update never comes. `reached-own-updated` asks the same of the design that is taken, and there it does come.

## States it has to reach

A model in which nothing happens keeps every rule. So `reached-own-met` finds a device that builds a part the other made its own, `reached-own-updated` an update beneath such a part, and `reached-question` a meeting in which the person has to choose.

## What it leaves out

- **Bounds.** Two places, two versions, one need. Lean has the closed project for any number (`Pins` in [`../warehouse-lean`](../warehouse-lean/README.md)).
- **All of it at once.** Every run leaves something out to stay small. None has undo together with a meeting, or damaged copies together with a part of one's own.
- **A change that stops halfway.** A change of parts is one change of the scene (D732), and the models of the scene take one as a single step ([`../scene`](../scene/README.md)). That the app writes it whole or not at all is taken for granted here.
- **The hash.** A version stands for its content, so two contents never share a pin here.
