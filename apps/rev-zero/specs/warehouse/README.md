# A project keeps the parts it brought

A project can hold parts from the app's library, and a part can need others: a board needs the radio chip on it. The library moves on with every update of the app. This is what a project builds then, on two devices that change it and meet again. It covers what Kani cannot see: an app that is updated between two steps, a second device, and a copy that somebody damaged. The rules of one step belong in `core/src/protocol/part_add.rs`, `part_lock.rs` and `part_meet.rs`, which have the rule for one line of the lock file so far. The decisions are in [warehouse.md](../../docs/decisions/warehouse.md).

`WarehouseDevices.tla` holds the design that is taken and those that are not, so that a run tells them apart and not an argument. It has three packages of a library, the person's own copy of one, two versions, two devices and one need.

## Run it

```sh
scripts/specs.sh         # everything
scripts/specs.sh fast    # every model with the fast checker
scripts/specs.sh quick   # the designs that are not taken, and the states that have to be reached
```

`expected.json` records the verdict of every configuration. The model is worked out elsewhere and taken over with `scripts/warehouse_specs.py <folder>`, so change it there.

## What holds

| Property              | In plain words                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Closed`              | Whatever a package of the project needs is in the project too, at the version needed, on each device, at every moment |
| `PlanClosed`          | The same for what a change that is under way will leave                                                               |
| `WholeBuilds`         | A project builds each package at the version it brought, whatever the library has become                              |
| `NeverOther`          | What is built is the version that was brought, or nothing                                                             |
| `NothingStray`        | A project's folder holds nothing that nobody asked for                                                                |
| `OnlyAsked`           | A change moves no package that the project had and that was not asked for                                             |
| `NeverBack`           | A change never moves a package back to an older version                                                               |
| `LibraryMovesNothing` | An update of the app changes no build of any project                                                                  |

Each run of the design checks all of them, with some of the actions switched on:

| Configuration       | What happens beside bringing, updating and dropping                               |
| ------------------- | --------------------------------------------------------------------------------- |
| `design-spoil`      | Copies are damaged and put back                                                   |
| `design-steps`      | A change stops between any two of its steps, is undone, and a part is made theirs |
| `design-meet`       | The two devices meet, and a part is made theirs                                   |
| `design-meet-spoil` | The two devices meet, and copies are damaged                                      |
| `design-meet-steps` | The two devices meet, and a change stops between any two of its steps             |

## Designs that are not taken

| Configuration               | The design                                        | What goes wrong                                                       |
| --------------------------- | ------------------------------------------------- | --------------------------------------------------------------------- |
| `mistake-pinned`            | Name the version, and read it from the library    | The library has moved on, and the project does not build              |
| `mistake-floating-other`    | Name the package only, and read the newest        | Something else is built than was brought                              |
| `mistake-floating-moves`    | The same                                          | An update of the app changes a finished model                         |
| `mistake-naive-bring`       | Bring only what was asked for                     | The board is there and its chip is not                                |
| `mistake-naive-update`      | Move whatever a need says                         | A package changes that nobody asked for                               |
| `mistake-naive-update-back` | The same                                          | A newer chip is replaced by an older one                              |
| `mistake-lock-first`        | Write the lock file first and the copies after it | The app stops in between, and the project names what it does not hold |
| `mistake-naive-meet`        | Two devices meet package by package               | The board comes from one and an unfitting chip from the other         |

## States it has to reach

A model in which nothing happens keeps every rule. So `reached-own-met` finds a device that builds a part the other made its own, and `reached-question` a meeting in which the person has to choose.

## What it leaves out

- **Bounds.** Two devices, two versions, one need. Lean has the closed project for any number (`Pins` in [`../warehouse-lean`](../warehouse-lean/README.md)).
- **All actions at once.** That run was stopped after 33 million states with nothing broken, and is not here.
- **The scene.** That what is placed in a project is a package it still holds is not in the model.
- **The hash.** A version stands for its content, so two contents never share a pin here.
