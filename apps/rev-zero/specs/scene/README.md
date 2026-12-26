# The live scene

Three specifications of how one Rev0 scene behaves when several things happen at once. **No app code implements them yet, and the design they specify is still under review, so a rule here can change before any code is written.** When code starts, the rules a device follows go in the core as pure functions and are proved with Kani, as every other rule is. These specifications cover what Kani cannot see: several devices, several agents, proposals in flight and shapes still being built.

| File               | What it covers                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SceneHistory.tla` | The history of a scene on several devices: changes, Undo, Redo and going back to a version, with events that arrive late, twice, out of order or never, an app that is killed and a backup that is put back                                       |
| `SceneCommit.tla`  | A person and several agents changing one scene on one device, where a table of rights that can change at any time says what each agent may do, with alternatives explored side by side, taken into the main scene or into one another, and closed |
| `SceneDisplay.tla` | What is drawn while shapes are still being built, on several surfaces at once (the screen, the room, a camera for pictures), and when a picture may be taken                                                                                      |

The meaning of a history (which value a register has for a given set of events) is defined once and proved for histories of any size in [`../scene-lean`](../scene-lean/Scene.lean). These specifications use the same definition and check the protocols around it on small instances.

## Run it

```sh
scripts/specs.sh         # everything
scripts/specs.sh quick   # the small models and the mistakes
```

`expected.json` records the verdict of every configuration, and a changed verdict fails the run.

## What holds

### History between devices

| Property              | In plain words                                                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ValidLogs`           | A device never holds an event without the events it follows                                                                                                                                  |
| `ShownIsFunction`     | The saved scene equals the scene worked out from nothing, although the app works events in one at a time                                                                                     |
| `SameEventsSameScene` | Two devices that worked in the same events show the same scene, whatever order the events came in                                                                                            |
| `UnanimousIntent`     | When the last presses about a change all hid it, it is hidden, and when they all showed it, it shows. Two devices that undo the same step at once undo it once                               |
| `StepsAreGestures`    | Changes that are undone together were made in one step                                                                                                                                       |
| `FollowsOnlyShown`    | An event follows only what its author had on screen                                                                                                                                          |
| `RewindIsExact`       | Going back to a version shows exactly that version's scene                                                                                                                                   |
| `UndoUndoesGoingBack` | Undo straight after going back to a version gives back the scene from before it                                                                                                              |
| `RedoUndoesUndo`      | Redo straight after Undo gives back the scene from before the Undo                                                                                                                           |
| `UndoKeepsTheRest`    | Undo changes only what the undone step wrote                                                                                                                                                 |
| `ChangeClearsRedo`    | Straight after a change, and straight after going back to a version, Redo is off                                                                                                             |
| `LinearUndo`          | A device working alone sees Undo and Redo walk back and forth along one line, on which going back to a version is one more step, and each button is on exactly when there is somewhere to go |
| `Settles`             | When people stop, every device comes to hold every event and to show the scene of all of them                                                                                                |

`Settles` assumes that events keep arriving and that the app keeps working them in. It assumes nothing about people.

### Agents and alternatives

| Property                 | In plain words                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoStaleRead`            | When a proposal or an edit landed, every register it had read still held the value it read                                                                                                                                                                                                                                                                                             |
| `NoFalseRefusal`         | A proposal is refused as out of date only when a register it read really changed                                                                                                                                                                                                                                                                                                       |
| `LandsWhereAsked`        | A change lands in the view its author named, whatever is on the screen                                                                                                                                                                                                                                                                                                                 |
| `OnlyPermitted`          | Every change was allowed by the device's table of rights at the moment it landed, whatever the table said when the change was proposed. A viewer never writes, a builder writes only in the alternatives it started, an agent stopped while its proposal waited is refused, and taking an alternative in needs the right to write in the target and the right to close the alternative |
| `ClosedIsFinal`          | Nothing lands in a view after it was closed, not even an edit by the person who is looking at it                                                                                                                                                                                                                                                                                       |
| `Isolated`               | A view holds what it started from and what landed in it, and nothing else                                                                                                                                                                                                                                                                                                              |
| `ReadYourWrites`         | The author of a landed change sees it                                                                                                                                                                                                                                                                                                                                                  |
| `AdoptIsExact`           | After an alternative is taken in, the target has the alternative's values where it changed, and its own elsewhere                                                                                                                                                                                                                                                                      |
| `CarefulIsFresh`         | An alternative taken in with care landed only when the target still held, for every register the alternative changed or was worked out from, the value the alternative started from or the alternative's own                                                                                                                                                                           |
| `AgentsTakeInWithCare`   | An alternative taken in by an agent landed only when the target was fresh in that same sense. Only the person can take one in over a value that has moved                                                                                                                                                                                                                              |
| `OneUndoRevertsAdoption` | Hiding the one event of an adoption gives back the scene from before it                                                                                                                                                                                                                                                                                                                |
| `Decided`                | Every proposal gets its answer                                                                                                                                                                                                                                                                                                                                                         |

`Decided` assumes only that the device keeps answering.

An adoption is one step here because the device works out what to write at the moment it adopts. An agent can ask for one; nothing is in flight between the plan and the landing. The target is the main view or another alternative. It ends the work in the alternative taken in: what is proposed to it afterwards is refused. The one event keeps, as its reads, what the alternative was worked out from. `CarefulIsFresh` does not trust that record: it follows every adoption back to the proposals and edits of the alternative that was taken.

The table of rights holds, for an agent, a right (fork, write or close) and a view. Everyone may look and the person may do everything. `Grant` and `Revoke` change the table at any time, as whoever starts and stops agents will, and the device reads it at the moment it decides. The one thing an agent's own call adds to the table is its rights to write in and to close an alternative it starts.

### Display

| Property             | In plain words                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PlacementIsCurrent` | A placement is drawn as soon as it is wanted, whatever is still being built                                                                                           |
| `LastGoodIsOwn`      | An item is drawn with a shape it wanted at some time, never with another item's shape                                                                                 |
| `DrawnIsHeld`        | Whatever is drawn, or morphed from, is still on the graphics card                                                                                                     |
| `BuiltOnce`          | A shape is built once, however many surfaces want it, unless it was thrown out in between                                                                             |
| `PictureIsExact`     | A picture shows exactly the scene that was asked for, which is the scene on its label, and no shape in between two builds                                             |
| `NoStepBack`         | An item that shows what it should keeps showing it until it should show something else                                                                                |
| `Settles`            | When people and agents stop, every surface comes to draw what it wants, every picture asked for is taken, no job runs and nothing unused is left on the graphics card |

`Settles` assumes that a free worker starts a needed job, that a job ends and that the screen keeps drawing.

## Mistakes it catches

Each `mistake-*` configuration turns one rule off and must fail, so the properties are known to be able to fail.

| Configuration                              | The rule that is turned off                                             | What goes wrong                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `SceneHistory.mistake-apply-on-arrival`    | Take an event only when all it follows is held                          | A device holds an Undo without the change it undoes                                                                  |
| `SceneHistory.mistake-latest-arrival-wins` | The later stamp wins                                                    | Two devices with the same events show different scenes                                                               |
| `SceneHistory.mistake-undo-toggles`        | A mark gives lengths, and the greatest counts                           | Two devices undo the same step at once and it comes back                                                             |
| `SceneHistory.mistake-trust-saved-scene`   | Compare the saved scene with the events held on starting                | After the app is killed the scene on screen is not the scene of its events                                           |
| `SceneHistory.mistake-step-counter`        | A step gets a name nobody used before                                   | After a backup is put back, one Undo takes two unrelated steps                                                       |
| `SceneHistory.mistake-follow-unseen`       | An event follows what its author had on screen                          | A change claims to come after one its author never saw, and wins over it                                             |
| `SceneHistory.mistake-forget-early`        | An event that came too early can come again                             | A device never gets an event and never shows the same scene as the others                                            |
| `SceneHistory.mistake-redo-after-change`   | Redo is off once a newer change is on screen                            | Redo brings back something that was undone before the last change                                                    |
| `SceneHistory.mistake-go-back-by-mark`     | Going back to a version is one change                                   | Undo after going back takes one more step away instead of taking it back                                             |
| `SceneCommit.mistake-land-unchecked`       | Refuse when a register the proposal read changed                        | A change built on an old value overwrites a newer one                                                                |
| `SceneCommit.mistake-whole-version-check`  | Compare the registers read, not the whole version                       | An agent is refused because of a change to something it never looked at                                              |
| `SceneCommit.mistake-land-on-screen`       | Land in the view the proposal names                                     | The person switches views and an agent's change lands in the wrong one                                               |
| `SceneCommit.mistake-hold-stale`           | Answer an out-of-date proposal at once                                  | A proposal waits for ever                                                                                            |
| `SceneCommit.mistake-trust-the-author`     | The device checks what the author may do                                | A viewer changes the scene                                                                                           |
| `SceneCommit.mistake-rights-when-proposed` | The device reads the table of rights when it decides                    | An agent that was stopped while its proposal waited still changes the scene                                          |
| `SceneCommit.mistake-adopt-by-union`       | An adoption is one event                                                | One Undo does not give back the scene from before the adoption                                                       |
| `SceneCommit.mistake-land-in-closed`       | A proposal to a closed view is refused                                  | An agent that was stopped still changes its alternative                                                              |
| `SceneCommit.mistake-adopt-ignores-reads`  | Care looks at what the alternative read, not only at what it changed    | An alternative placed beside a thing the person has since moved is taken in without a word                           |
| `SceneCommit.mistake-adopt-forgets-reads`  | The change that takes an alternative in keeps what the alternative read | An alternative is taken into another, and that one into the main scene beside a thing that has moved, without a word |
| `SceneCommit.mistake-agents-insist`        | Only the person takes an alternative in without care                    | An agent takes its alternative in over a value the person has since changed                                          |
| `SceneDisplay.mistake-lanes-by-position`   | A lane belongs to an item                                               | Removing the first item draws the second with the first one's shape                                                  |
| `SceneDisplay.mistake-placement-waits`     | A placement is drawn as soon as it is wanted                            | A dragged part stays where it was until its shape is rebuilt                                                         |
| `SceneDisplay.mistake-late-delivery`       | A finished shape goes to the lanes that want it now                     | A shape that arrives late replaces the newer one already on screen                                                   |
| `SceneDisplay.mistake-job-per-view`        | One job for a shape, whoever wants it                                   | Two surfaces build the same shape twice                                                                              |
| `SceneDisplay.mistake-free-while-morphing` | Free a shape when nothing draws it or morphs from it                    | A morph reads a shape that is no longer on the graphics card                                                         |
| `SceneDisplay.mistake-picture-at-once`     | A picture waits until its camera is settled                             | An agent gets a picture of a half-built scene                                                                        |
| `SceneDisplay.mistake-camera-turns`        | A camera does not turn while its picture is awaited                     | The scene changes while the picture waits, and the picture shows another scene than the one asked for                |
| `SceneDisplay.mistake-camera-morphs`       | A camera's lane takes its shape at once                                 | A camera that is used again takes a picture of a shape halfway between two builds                                    |
| `SceneDisplay.mistake-front-only`          | Jobs are started for every surface                                      | An alternative that is not on screen is never built                                                                  |

## Actions and the code to come

Every function named here is planned in `core/src/protocol/scene/`, and none exists yet.

| Action                       | What will perform it                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SceneHistory.Change`        | `history::append` with a change, from `ModelDocument.change`                                                                               |
| `Undo`, `Redo`               | `history::undo_plan`, `redo_plan`, then `history::append` with the one mark                                                                |
| `Rewind`                     | `history::restore_plan`, then `history::append` with the one change                                                                        |
| `Admit`                      | `history::admit`, when a device receives an event (no transport is built)                                                                  |
| `Apply`                      | `history::apply`, which works one event into the saved scene                                                                               |
| `Crash`, `Restore`           | `history::resume`, on starting the app                                                                                                     |
| `SceneCommit.Propose`        | An agent tool call that changes the scene, with the registers its tools read                                                               |
| `Decide`, `Edit`             | `commit::decide`, run on the main actor with what `rights::may` says at that moment; a person's edit is a proposal that is decided at once |
| `Fork`, `Show`, `Close`      | `views::fork`, `views::show`, `views::close`                                                                                               |
| `Grant`, `Revoke`            | `rights::grant` and `rights::revoke`, called by whatever starts and stops agents, never by a tool call of an agent                         |
| `Adopt`                      | `views::adopt_plan` and `commit::decide` in one step, so nothing changes in between; `views::close` for the alternative taken in           |
| `SceneDisplay.Turn`          | `display::turn`, with the patches from `present::diff`                                                                                     |
| `Start`, `Finish`            | `display::next_jobs` and `display::finished`; the jobs themselves are `Engine` builds                                                      |
| `Show`, `Morphed`, `Release` | `display::step` and `display::release`, called by the Metal viewer and the room                                                            |
| `Evict`                      | `ResultStore.evict`, under memory pressure                                                                                                 |
| `Ask`, `Take`                | `display::capture_ready`, on the camera made for each picture: for the assistant's `look` tool and the pictures kept with a conversation   |

## What it leaves out

- **Bounds.** Two devices, two registers and three to eight events; one person, up to three agents (an admin, one or two builders, a viewer), two or three views, one to four events and up to two changes of the table of rights; a screen and a camera, two items, two shapes and two or three changes of the scene. TLC checks every order of events within those bounds and says nothing beyond them. The laws that do not depend on a bound are proved in `../scene-lean`.
- **What a register holds.** A register stands for one file, one parameter or one placement. That a merged scene makes sense as a model is outside these specifications; the app builds a scene before it shows it.
- **Which scene a version gives.** `SceneDisplay` starts from the scene a surface wants. `SceneHistory` and the Lean files say which scene that is.
- **Where the person looks, in three runs.** `SceneCommit.target-nested`, `SceneCommit.target-two-builders` and `SceneCommit.mistake-adopt-forgets-reads` keep the person on the main view (`PersonStays`), so that three views with three or four events stay within the time a run may take. Agents work in every view there, and the other runs let the person look at and edit any view.
- **Who gets which rights.** `Grant` and `Revoke` stand for whatever starts and stops agents. The model lets them happen at any time and checks that the device decides by the table as it is at that moment. Which agent gets which rights, and when, is a rule of the agent runtime and is not specified here.
- **Marks in `SceneCommit`.** Undo is in `SceneHistory` and in the Lean files. `SceneCommit` checks an adoption by hiding its event. Going back to a version is a write like any other there.
- **A build that fails.** It is a result like any other: the shape an item wants then names the failure. How a lane draws it (the last good shape dimmed on the screen, a marked box in a picture) is below `SceneDisplay`.
- **A version of another view.** `SceneHistory` goes back only to earlier versions of the same history. The Lean law covers any version.
- **Transport.** How events travel between devices, and the server that would keep them, are not designed here beyond the rule for taking an event in.
- **Time.** How long a build takes, which job a free worker picks first and how many frames a morph lasts. The order of jobs is a rule for Kani, because it lives on one device.
- **Fairness between surfaces.** `Settles` assumes that every needed job is started at some point. The rule that makes this true is a rule of the scheduler, to be proved with Kani.
- **How long an unused shape stays on the graphics card.** The model frees it at some point after nothing draws it. The app may keep it a while, so that an Undo need not load it again.
- **A drag.** A value under a moving finger is shown and built but not recorded, so it is not an event here.
