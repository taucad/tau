# Decisions: the live scene

The scene that a person and several agents change at the same time. The models of it are in [`specs/scene`](../../specs/scene/README.md) and [`specs/scene-lean`](../../specs/scene-lean/Scene.lean). What is here so far is its core: the history, who may change what, and saving. Nothing in the app uses it yet.

## D110: The history of a scene is a line of changes that only grows, and everything on screen is worked out from it

A change gives registers values: a file's text, a parameter, where an item stands. Undo adds a mark that says a change does not count, and Redo another. Going back adds a change. So nothing that was ever there is lost, and Undo, versions and alternatives follow the same few rules (`core/src/protocol/scene/`).

## D111: On one device a version is named by its newest event

Each event follows exactly one other, so the events of a view are a line and its end says everything. Two lines that come together are only possible once scenes are shared between devices. An event has its view and its depth in it, so that day needs no new form for the old ones.

## D112: One function decides every ask, and what it gives back is recorded before it is true

`step` takes the scene and an ask and gives the next scene, the answer and one record. `SceneLog` writes that record and only then takes the new scene. When the record cannot be written, the scene is as it was and whoever asked is told. A step that makes several things, such as a drag's change and the Undo pressed during it, is one record, so no start finds half of it.

## D113: A change says what it saw, and is refused when that reads differently now

It names each register it was worked out from, with its value then. Other changes in between are no reason to refuse, which is what lets several agents work at once. The answer says which registers were touched meanwhile. An agent waits for a register that the person's hand is on, and the person never waits.

## D114: A scene is worked out from its whole log when a project is opened, and there is no saved copy of it

The design has one, so that a start need not read everything. But a copy can disagree with the log, and most of the rules for starting again were about that. Opening a project of 5,200 events took 60 ms on the build machine. When the time it takes on a phone can be felt, the copy comes back, and its rules are in the design.

## D115: The events of an open project are in memory, and the contents they name are files

An event takes a few hundred bytes. The design reads older ones from the disk, which makes every question about the past one that can fail. A hundred thousand changes would take tens of megabytes; the limit in `memory_plan` comes before that.

## D116: What a start cannot use is kept beside the log, and a log it does not understand is left alone

A record has its length and a digest in front. What is behind the last whole record is most often half a record from when the app was stopped. It is cut off, because nothing may follow half a record, and saved in a file of its own, in case it was more. A record that is whole and still cannot be taken in comes from another version of the app, so the project does not open and nothing is changed.

## D117: The drag that the app was stopped in is recorded once, when the project is opened again

The view in front and what the hand is on are saved with each move, without waiting for the disk. A draft names a request that no other change has, so a start sees whether it was recorded already. It is dropped then, and also when what it was on reads differently now.

## D118: The scene's proofs run on their own, over lists of four

They take four minutes where the app's others take seconds (`scripts/scene.sh`), so the build runs them when a file they read has changed. A list that grows costs the prover more than the rules do, so in the proofs a list has room for four and a name is one byte. Of 32 mistakes put into the code on purpose, they caught all.

## D119: A project opens on a full disk, with the drag it could not record still in the hand

The next thing the person does records it. Refusing to open would keep a person from looking at a project, or exporting it, until they had made room.

## D120: The core refuses a value of the wrong kind, and any word about whether the first item is there

The line of events only grows, so a wrong value would stay for every later reader to cope with. The first item is there while the project has a starting file, and shows that file (`Register::takes`).
