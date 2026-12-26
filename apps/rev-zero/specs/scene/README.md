# The live scene

Three specifications of how one Rev0 scene behaves when several things happen at once. **No app code implements them yet, and the design they specify is still under review, so a rule here can change before any code is written.** When code starts, the rules a device follows go in the core as pure functions and are proved with Kani, as every other rule is. These specifications cover what Kani cannot see: several devices, several agents, proposals in flight and shapes still being built.

| File               | What it covers |
| ------------------ | -------------- |
| `SceneHistory.tla` | The history of a scene on several devices: changes that serve requests which take turns, the steps a device names for them, Undo, Redo and going back to a version, with events that arrive late, twice, out of order or never, an app that is killed and a backup that is put back |
| `SceneCommit.tla`  | A person and several agents changing one scene on one device: proposals that carry the values they were worked out from, an agent's going back, the person's unfinished edit, a table of rights that can change at any time and an agent that is ended, with alternatives explored side by side, taken into the main scene or into one another, and closed |
| `SceneDisplay.tla` | What is drawn while shapes are still being built, on several surfaces at once (the screen, the room, a camera for pictures), which lanes a finished build goes to, and when a picture may be taken |

The meaning of a history (which value a register has for a given set of events) is defined once and proved for histories of any size in [`../scene-lean`](../scene-lean/Scene.lean). These specifications use the same definition and check the protocols around it on small instances.

## Run it

```sh
scripts/specs.sh         # everything, with TLC and Lean
scripts/specs.sh fast    # every model with the fast checker
scripts/specs.sh quick   # the small models, the mistakes and the proofs
```

`expected.json` records the verdict of every configuration, and a changed verdict fails the run.

The configurations and `expected.json` are written by [`configs/generate.py`](configs/generate.py) from the three tables beside it. A table gives, for each run, what differs from its base, what a passing run covers and, for a mistake, the one property it must break. Change a table, run `python3 specs/scene/configs/generate.py`, then run the checks.

## What holds

### History between devices

| Property              | In plain words |
| --------------------- | -------------- |
| `ValidLogs`           | A device never holds an event without the events it follows |
| `ShownIsFunction`     | The saved scene equals the scene worked out from nothing, although the app works events in one at a time |
| `SameEventsSameScene` | Two devices that worked in the same events show the same scene, whatever order the events came in |
| `UnanimousIntent`     | When the last presses about a change all hid it, it is hidden, and when they all showed it, it shows. Two devices that undo the same step at once undo it once |
| `StepsAreGestures`    | Changes that carry one step's name were made as one step: a run of one request's changes on the device that landed them, with nothing else between them |
| `FollowsOnlyShown`    | An event follows only what its author had on screen |
| `RewindIsExact`       | Going back to a version shows exactly that version's scene |
| `UndoUndoesGoingBack` | Undo straight after going back to a version, in a step of its own, gives back the scene from before it |
| `RedoUndoesUndo`      | Redo straight after Undo gives back the scene from before the Undo |
| `UndoKeepsTheRest`    | Undo changes only what the undone step wrote |
| `ChangeClearsRedo`    | Straight after a change, whether it was made on the device or arrived from another one, and straight after going back to a version, Redo is off |
| `LinearUndo`          | A device working alone sees Undo and Redo walk back and forth along one line. Two requests that take turns make a step at each turn, a going back is part of the step it lands in, and each button is on exactly when there is somewhere to go |
| `Settles`             | When people stop, every device comes to hold every event and to show the scene of all of them |

A change serves a request: one turn of an assistant, or one thing the person did. The device that lands a change names its step: the step of the newest event on its screen when that event is a change of the same request made there, and a name nobody used before otherwise. It remembers nothing between two changes to do this, so an app that is killed or a backup that is put back cannot leave a step open. Requests are numbered by each device for itself, and a device's first change serves request 1 in every run. That loses nothing, because a change never joins a change made on another device.

Redo takes back the newest press that still hides something and had seen every change in scope that counts now. Whether the button is on asks only what a press followed, never which of two events has the greater address. Which of two presses made apart it takes back first is the order's choice, as for any two events made apart.

`Settles` assumes that events keep arriving and that the app keeps working them in. It assumes nothing about people.

### Agents and alternatives

| Property                 | In plain words |
| ------------------------ | -------------- |
| `NoStaleRead`            | When a proposal, an edit or a draft landed, every register it had read still held the value it read. A write reads what it overwrites, so nothing made from an old value replaces a newer one |
| `NoFalseRefusal`         | A proposal is refused as out of date only when a register it read really changed |
| `LandsWhereAsked`        | A change lands in the view its author named, whatever is on the screen |
| `OnlyPermitted`          | Every change was allowed by the device's table of rights at the moment it landed, whatever the table said when the change was proposed. A viewer never writes, a builder writes only in the alternatives it started, an agent stopped while its proposal waited is refused, and taking an alternative in needs the right to write in the target and the right to close the alternative |
| `EndedLandsNothing`      | An agent that was ended lands nothing afterwards, whatever it still had waiting |
| `ClosedIsFinal`          | Nothing lands in a view after it was closed, not even an edit by the person who is looking at it |
| `Isolated`               | A view holds what it started from and what landed in it, and nothing else |
| `ReadYourWrites`         | The author of a landed change sees it |
| `BackSawEverything`      | An agent's going back to an earlier version landed only when nothing had landed in the view after the version the agent saw |
| `BackIsExact`            | After it, the view reads as the version that was asked for |
| `AdoptIsExact`           | After an alternative is taken in, the target has the alternative's values where it changed, and its own elsewhere |
| `CarefulIsFresh`         | After an alternative is taken in with care, every register that the work taken in was worked out from holds, in the target, the value that work read, a value that work wrote, or the value the alternative itself held. So care never lets work into a view that was worked out from a value the view has replaced |
| `AgentsTakeInWithCare`   | An alternative taken in by an agent landed only when the target was sound in that same sense. Only the person can take one in over a value that has moved |
| `OneUndoRevertsAdoption` | Hiding the one event of an adoption gives back the scene from before it |
| `Decided`                | Every proposal gets its answer |

`Decided` assumes only that the device keeps answering.

An adoption is one step here because the device works out what to write at the moment it adopts. An agent can ask for one; nothing is in flight between the plan and the landing. The target is the main view or another alternative. It ends the work in the alternative taken in, also when the target held all of it already and no event is made: what is proposed to the alternative afterwards is refused. The one event keeps, as its reads, what the alternative was worked out from.

`CarefulIsFresh` is said of what was really read. It follows every adoption back to the proposals, edits and drafts whose work it carried, through any alternative taken in on the way, and compares the values they read with what the target holds afterwards. It does not trust what the event of an adoption kept. The third case, the value the alternative itself held, is there because the person may take an alternative in without care: what that brought into a view is then that view's own.

An agent's going back is a proposal too. It names the version it wants and carries the version it saw, and it is refused when anything landed in between, because it replaces everything. Its one event keeps what the values it brought back were worked out from, so that care still asks for it when the alternative is taken in (`target-go-back-in-alternative`).

A draft is the person's unfinished edit: registers that show, on their screen, a value that is not an event yet. `Begin` puts the hand down, `Record` lifts it, and `Drop` lifts it where it came down, which records nothing. In between, whatever an agent asks that reads or writes one of those registers in that view is refused, a going back in that view is refused, and the view is not closed or taken into another. The person's other actions wait for `Record` here, which stands for the rule that they record the draft first.

The answer to the agent then says that the person's hand is on those registers. That is another answer than out of date: nothing the agent read has changed yet, so its runtime waits until the hand lifts and asks again as before, with no model run, and the device then decides as ever. The models do not tell one refusal from another. The order of the answers is in `../scene-lean` (`verdict`, `careVerdict`, `backVerdict`, `withHand`).

The table of rights holds, for an agent, a right (fork, write or close) and a view. Everyone may look and the person may do everything. `Grant` and `Revoke` change the table at any time, as whoever starts and stops agents will, and `End` takes every right of an agent in one step and for good. The device reads the table at the moment it decides. The one thing an agent's own call adds to the table is its rights to write in and to close an alternative it starts.

### Display

| Property             | In plain words |
| -------------------- | -------------- |
| `PlacementIsCurrent` | A placement is drawn as soon as it is wanted, whatever is still being built |
| `LastGoodIsOwn`      | An item is drawn with a shape it wanted at some time, never with another item's shape |
| `DrawnIsHeld`        | Whatever is drawn, or morphed from, is still on the graphics card |
| `BuiltOnce`          | A shape is built once, however many surfaces want it, unless it was thrown out in between |
| `PictureIsExact`     | A picture shows exactly the scene that was asked for, which is the scene on its label, and no shape in between two builds |
| `ShowsWhatIsBuilt`   | An item is drawn with the shape it wants as soon as that shape is built. Nothing built waits to be shown |
| `EveryBuildShows`    | A build that ends is drawn by every lane it was started for that still draws something older, even when its item wants something newer by then. A shape that keeps changing faster than it can be built is still seen to change |
| `ForwardOnly`        | A lane never goes from a shape its item wanted later to one it wanted earlier |
| `NoStepBack`         | An item that shows what it should keeps showing it until it should show something else |
| `Settles`            | When people and agents stop, every surface comes to draw what it wants, every picture asked for is taken, no job runs and nothing unused is left on the graphics card |

A lane changes its shape at two moments only, each in the same step as its cause: when its surface turns to another scene and the shape its item now wants is built already, and when a build ends. A build that ends goes to every lane whose item wants it now, and to every lane it was started for that still draws something older. A lane and a build both remember the turn of the surface at which the shape was wanted, which is how "older" is told when two builds run at once.

`Settles` assumes that a free worker starts a needed job, that a job ends and that a morph ends.

## Mistakes it catches

Each `mistake-*` configuration turns one rule off and must fail, so the properties are known to be able to fail.

| Configuration | The rule that is turned off | What goes wrong |
| ------------- | --------------------------- | --------------- |
| `SceneHistory.mistake-apply-on-arrival`        | Take an event only when all it follows is held | A device holds an Undo without the change it undoes |
| `SceneHistory.mistake-latest-arrival-wins`     | The later stamp wins | Two devices with the same events show different scenes |
| `SceneHistory.mistake-undo-toggles`            | A mark gives lengths, and the greatest counts | Two devices undo the same step at once and it comes back |
| `SceneHistory.mistake-trust-saved-scene`       | Compare the saved scene with the events held on starting | After the app is killed the scene on screen is not the scene of its events |
| `SceneHistory.mistake-step-counter`            | A new step gets a name nobody used before | After a backup is put back, two unrelated steps carry one name, and one Undo takes both |
| `SceneHistory.mistake-step-is-the-request`     | A step ends when something else lands | Two requests take turns, and one Undo takes back the newest change together with an older one of the same request, leaving the other request's change between them |
| `SceneHistory.mistake-follow-unseen`           | An event follows what its author had on screen | A change claims to come after one its author never saw, and wins over it |
| `SceneHistory.mistake-forget-early`            | An event that came too early can come again | A device never gets an event and never shows the same scene as the others |
| `SceneHistory.mistake-redo-after-change`       | Redo takes back a press only if that press had seen every change that counts now | Redo brings back something that was undone before the last change |
| `SceneHistory.mistake-go-back-by-mark`         | Going back to a version is one change | Undo after going back takes one more step away instead of taking it back |
| `SceneCommit.mistake-land-unchecked`           | Refuse when a register the proposal read changed | A change built on an old value overwrites a newer one |
| `SceneCommit.mistake-whole-version-check`      | Compare the registers read, not the whole version | An agent that read and wrote one thing is refused because the person changed another |
| `SceneCommit.mistake-land-on-screen`           | Land in the view the proposal names | The person looks at one view while an agent's change names another, and it lands in the one on screen |
| `SceneCommit.mistake-hold-stale`               | Answer an out-of-date proposal at once | A proposal waits for ever |
| `SceneCommit.mistake-trust-the-author`         | The device checks what the author may do | An agent writes in a view where the table gives it no right |
| `SceneCommit.mistake-rights-when-proposed`     | The device reads the table of rights when it decides | An agent that was stopped while its proposal waited still changes the scene |
| `SceneCommit.mistake-go-back-unseen`           | A going back is refused when the view moved since its author saw it | An agent goes back to a version and takes away an edit the person made meanwhile |
| `SceneCommit.mistake-land-under-the-hand`      | What touches a drafted register is refused until the draft is recorded | An agent changes a value while the person's hand is on it, and the person's edit then replaces a change they never saw |
| `SceneCommit.mistake-adopt-by-union`           | An adoption is one event | One Undo does not give back the scene from before the adoption |
| `SceneCommit.mistake-land-in-closed`           | A proposal to a closed view is refused | An agent that was stopped still changes its alternative |
| `SceneCommit.mistake-adopt-ignores-reads`      | Care looks at what the alternative read, not only at what it changed | An alternative placed beside a thing the person has since moved is taken in without a word |
| `SceneCommit.mistake-adopt-forgets-reads`      | The change that takes an alternative in keeps what the alternative read | Work that read a value is taken into an alternative, and that one into the main scene with care, where the person has since changed the value, without a word |
| `SceneCommit.mistake-agents-insist`            | Only the person takes an alternative in without care | An agent takes its alternative in over a value the person has since changed |
| `SceneDisplay.mistake-lanes-by-position`       | A lane belongs to an item | Removing the first item draws the second with the first one's shape |
| `SceneDisplay.mistake-placement-waits`         | A placement is drawn as soon as it is wanted | A dragged part stays where it was until its shape is rebuilt |
| `SceneDisplay.mistake-only-what-is-wanted-now` | A finished shape also goes to the lanes it was started for | A shape that keeps changing while it is built is never drawn |
| `SceneDisplay.mistake-late-delivery`           | A finished shape goes to a lane it was started for only when that lane draws something older | A shape that arrives late replaces the newer one already on screen |
| `SceneDisplay.mistake-forward-without-order`   | A lane and a build remember the turn at which the shape was wanted | Two builds run at once, the older one ends last and replaces the newer one on screen |
| `SceneDisplay.mistake-job-per-view`            | One job for a shape, whoever wants it | Two surfaces build the same shape twice |
| `SceneDisplay.mistake-free-while-morphing`     | Free a shape when nothing draws it or morphs from it | A morph reads a shape that is no longer on the graphics card |
| `SceneDisplay.mistake-picture-at-once`         | A picture waits until its camera is settled | An agent gets a picture of a half-built scene |
| `SceneDisplay.mistake-camera-turns`            | A camera does not turn while its picture is awaited | The scene changes while the picture waits, and the picture shows another scene than the one asked for |
| `SceneDisplay.mistake-camera-morphs`           | A camera's lane takes its shape at once | A camera that is used again takes a picture of a shape halfway between two builds |
| `SceneDisplay.mistake-front-only`              | Jobs are started for every surface | An alternative that is not on screen is never built |

A mistake run checks only the property it names, so it can end in two ways: that property fails, or the run passes and `expected.json` no longer matches.

## Actions and the code to come

Every function named here is planned in `core/src/protocol/scene/`, and none exists yet.

| Action | What will perform it |
| ------ | -------------------- |
| `SceneHistory.Change`   | `history::step_for` names the step, then `history::append` with the change, from `ModelDocument.change` |
| `Undo`, `Redo`          | `history::undo_plan`, `redo_plan`, then `history::append` with the one mark. Only the person's two buttons make marks |
| `Rewind`                | `history::restore_plan` and `history::step_for`, then `history::append` with the one change |
| `Admit`                 | `history::admit`, when a device receives an event (no transport is built) |
| `Apply`                 | `history::apply`, which works one event into the saved scene |
| `Crash`, `Restore`      | `history::resume`, on starting the app |
| `SceneCommit.Propose`   | An agent tool call that changes the scene, with the registers its tools read and the values they held |
| `ProposeBack`           | An agent's call to go back to an earlier version of the view it works in, with the version it saw |
| `Decide`, `Edit`        | `commit::decide` for a proposal and `commit::decide_back` for a going back, run by the one owner of the scene's state with what `rights::may` says at that moment; a person's edit is a proposal that is decided at once |
| `Begin`, `Record`, `Drop` | `drafts::begin` when the person's hand comes down on something, `drafts::record` when it lifts, which is a proposal decided at once, and `drafts::drop` when it lifts where it came down |
| `Fork`, `Show`, `Close` | `views::fork`, `views::show`, `views::close` |
| `Grant`, `Revoke`, `End` | `rights::grant`, `rights::revoke` and `rights::end`, called by whatever starts and stops agents, never by a tool call of an agent |
| `Adopt`                 | `views::adopt_plan` and `commit::decide_care` in one step, so nothing changes in between; `views::close` for the alternative taken in |
| `SceneDisplay.Turn`     | `display::turn`, with the patches from `present::diff`; it also says which lanes take a shape that is built already |
| `Start`, `Finish`       | `display::next_jobs` and `display::finished`, which says which lanes take the shape; the jobs themselves are `Engine` builds |
| `Morphed`, `Release`    | `display::step` and `display::release`, called by the Metal viewer and the room |
| `Evict`                 | `build::evict`, under memory pressure (today's store calls it `tidy`) |
| `Ask`, `Take`           | `display::capture_ready`, on the camera made for each picture: for the assistant's `look` tool and the pictures kept with a conversation |

## What it leaves out

- **Bounds.** One or two devices, two registers, two requests for each device and three to eight events; one person, up to three agents (an admin, one or two builders, a viewer), one to three views, two registers, one to four events, one or two proposals, up to two changes of the table of rights, one going back and two drafts; a screen and a camera, one or two items, two or three shapes and two or three changes of the scene. TLC checks every order of events within those bounds and says nothing beyond them. The laws that do not depend on a bound are proved in `../scene-lean`.
- **What a register holds.** A register stands for one file, one parameter or one placement. That a merged scene makes sense as a model is outside these specifications; the app builds a scene before it shows it.
- **Which scene a version gives.** `SceneDisplay` starts from the scene a surface wants. `SceneHistory` and the Lean files say which scene that is.
- **Where the person looks, in two runs.** `SceneCommit.target-nested` and `SceneCommit.mistake-adopt-forgets-reads` keep the person on the main view (`PersonStays`), so that three views with four events stay within the time a run may take. Agents work in every view there, and the other runs let the person look at and edit any view.
- **Who gets which rights.** `Grant` and `Revoke` stand for whatever starts and stops agents. The model lets them happen at any time and checks that the device decides by the table as it is at that moment. Which agent gets which rights, and when, is a rule of the agent runtime and is not specified here.
- **Marks in `SceneCommit`.** Undo is in `SceneHistory` and in the Lean files. `SceneCommit` has no marks and checks an adoption by hiding its event.
- **Taking a step back.** An agent takes a step back by naming it, and the device decides that in one step from the events it holds. Nothing waits in between that could go out of date, so no run here covers it: what is written and what stops it are the functions `stepBack` and `careVerdict`, proved in `../scene-lean` and replayed from its traces.
- **A build that fails.** It is a result like any other: the shape an item wants then names the failure. How a lane draws it (the last good shape dimmed on the screen, a marked box in a picture) is below `SceneDisplay`.
- **A version of another view.** `SceneHistory` goes back only to earlier versions of the same history. The Lean law covers any version.
- **Transport.** How events travel between devices, and the server that would keep them, are not designed here beyond the rule for taking an event in.
- **Time.** How long a build takes, which job a free worker picks first and how many frames a morph lasts. The order of jobs is a rule for Kani, because it lives on one device.
- **Fairness between surfaces.** `Settles` assumes that every needed job is started at some point. The rule that makes this true is a rule of the scheduler, to be proved with Kani.
- **How long an unused shape stays on the graphics card.** The model frees it at some point after nothing draws it. The app may keep it a while, so that an Undo need not load it again.
- **What is under the hand.** `SceneCommit` knows which registers a draft holds, not the values that pass under the finger: those are shown and built but are not events. Between devices, an event that arrives for a drafted register waits until the draft is recorded. That rule is on the design page and in no run here, because nothing is built that could deliver such an event.
- **Sending a shape to the graphics card.** A lane changes here in the same step as its cause. The time the card takes to receive a shape is below the model: the app draws a lane's new shape once the card has it, and takes a picture only then.
