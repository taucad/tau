# The parts warehouse

Parts that a person buys or makes, such as a screw of a standard, a bearing or a board. Each is described once, with what it can be set to, and placed as often as somebody likes. A wrong value is refused by name.

The rules are in `core/src/protocol/part_*.rs` with their proofs, the statements for any size in [`specs/warehouse-lean`](../../specs/warehouse-lean/README.md), and two devices with one project in [`specs/warehouse`](../../specs/warehouse/README.md). **Nothing of it is in the app yet:** the files are there, each with one small rule and its proof.

D701 to D760 are for this subject. The decisions below are settled. The others are listed at the end and are written down with the change that needs them.

## D701: A project names a part by its content, and keeps a copy of it

A project says which part it brought with a pin, a hash of that part's files, and holds exactly those files. A name alone fails when the library moves on, because the same project then builds something else. A copy alone forgets what it is a copy of, so nobody can update or check it. TLC shows both faults, and that the two together have neither (`specs/warehouse`). The project stays whole, as with real things (D352).

## D703: A pin is the SHA-256 of a list

The list has a line for each file of the package, with its hash and its name, and a line for each package it needs, with that one's pin. The lines stand in the order of the names. So one pin names a part with everything in it, and a chip that changes under a board changes the board's pin. That the list tells its lines, and that the order of reading does not matter, is proved in `Pins.lean`.

## D705: A build reads the project and nothing else

It asks neither the library nor the network. A project then builds offline and on another device, and gives the same.

## D708: Only the warehouse writes in `parts/`

The person's own parts in `parts/own/` are theirs and the assistant's to write. The copies beside them are not. The check stands where a name is let through, because one that stands where files are read comes too late. Capitals make no difference to it, as `Parts` and `parts` are one folder on a phone (`part_guard.rs`).

## D709: Who made a part, and under which licence, stands in the list of parts

There is no file of notices. An export is one file and a link is a version in Git, so nobody would find one.

## D718: A part made of parts points at them

A board places the radio chip in its own datasheet, with what the chip is set to, and a choice of the board can switch it off. This is what OpenUSD does already. A part that only holds others and has no shape is not made: a battery holder is a part, and the cells are placed beside it.

## D719: What a part says about itself is written once

It stands in `part.usda`, the datasheet. The JSON that the assistant reads, the list of parts and the index of a library are worked out from it. What people and the assistant see of a choice is its label, such as M2.5. OpenUSD takes no dot in a name, so the file has `M2_5`, and `part_datasheet.rs` turns one into the other.

The index is `library.json` (`core/src/warehouse/index.rs`). It has the pins and the words that a part is found by. It is written when the app is built and is not checked in, so two changes that each add a part never touch the same file.

## D722: A part is found by its words, without a model

The assistant turns “the little screws for a Pi” into “M2.5 socket head screw” before it asks, so the search only has to count words. A word in a part's name counts three, in the label of a choice two, elsewhere one, and the beginning of a word half of that (`part_search.rs`). The bar is the right part among five for 95 of 100 questions that whoever wrote the search has not seen. That is measured and not proved.

## D723: Categories are a fixed list of two levels

A part with another category is not let in. A list that grows by typing errors cannot be browsed.

## D724: The generic shapes of `packages/warehouse` are where some models start

Only their geometry is used. They claim no standard, and their sizes are nobody's.

## D725: A part is held against numbers that do not come from its model

Each number of a datasheet is read from two public sources that do not depend on each other and agree. Both are recorded. A size that only one source has, or that two give differently, is left out of the part. The expected size and volume are worked out by hand. A model checked against itself is always right.

## D727: A part may have models in several languages

A device builds the first that it reads, in the part's order, and says so when it reads none (`part_model.rs`). The datasheet says what the part is, so a new kernel is a new file and changes no project.

## D728: The library comes with the app

It is a resource like the real things. A part's model is code, and code reaches a device only with the app (D12). No server keeps old parts. A project's own saved versions hold every one it ever had.

## D729: The real things become parts later

Until then both work. A thing that somebody changed in a project stays as it is and stays theirs (D352).

## D730: Code that several parts share is a package too

It has no shape, and a part needs it like any other. A model reads its kernel, the files of its own package and those of packages it needs. What the app serves from itself would change with the app, under a pin that stays the same.

## D731: A part is placed as a thing of the scene or in an assembly's file

Adding one by hand makes a thing of the scene, and an assembly holds prims. One function reads what either gives the part, and the check, the list of parts and the JSON all go by its answer. Two checks would drift apart.

## D738: A person never reads the name of a file or of a value

They read what they called the thing, what the part is called and what the value is in words: “Lid screw: with thread M3 the length under the head goes from 5 to 30 mm.” The assistant gets the names.

## Still to be written down

| Number           | What it decides                                                                      |
| ---------------- | ------------------------------------------------------------------------------------ |
| D702, D704       | Where a package lies, what a library is called, and what a line of the lock file has |
| D706, D707       | What an update may change, and what happens to a copy that somebody changed          |
| D710 to D715     | How a datasheet declares a value, its unit, its range and its rules                  |
| D716             | What a project may say about a part it did not make                                  |
| D717             | What a part has to be to get into a library                                          |
| D720, D735, D736 | The list of parts, weight, material and what counts as bought                        |
| D721             | A person's own projects as libraries                                                 |
| D732, D733       | How a change of parts is kept and undone, and how two devices or two ideas meet      |
| D734             | Where the table of standard screws in `core/workshop/hardware.ts` gets its numbers   |
