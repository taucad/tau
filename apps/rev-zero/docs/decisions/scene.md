# Decisions: the live scene

The scene that a person and several agents change at the same time. The models of it are in [`specs/scene`](../../specs/scene/README.md) and [`specs/scene-lean`](../../specs/scene-lean/Scene.lean). Every project that is open in the app is one of these scenes.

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

An event takes a few hundred bytes. The design reads older ones from the disk, which makes every question about the past one that can fail. A hundred thousand changes would take tens of megabytes. A limit in `memory_plan` is still to come, and has to before anybody gets there. Many presses of Undo count too, and make a project slower to open.

## D116: What a start cannot use is kept beside the log, and a log it does not understand is left alone

A record has its length and a digest in front. What is behind the last whole record is most often half a record from when the app was stopped. It is cut off, because nothing may follow half a record, and saved in a file of its own, in case it was more. No such file is ever written over. When the disk has no room for it, nothing is cut, and it is saved before the next record is written. When whole records stood behind the damage, or the plain files were written from a version that the log no longer has, more was lost than an unfinished record, and the app says so. The first eight bytes are read the same way: only a mark that a later version of the app could have written closes the project, and not when the first record behind it is whole and in this one's form. A record that is whole and still cannot be taken in comes from another version of the app, so the project does not open and nothing is changed.

## D117: The drag that the app was stopped in is recorded once, when the project is opened again

The view in front and what the hand is on are saved with each move, without waiting for the disk. A draft names a request that no other change has, so a start sees whether it was recorded already. It is dropped then, and also when what it was on reads differently now.

A log that holds no event yet begins with the plain files, and the draft comes after them: a draft is never the first event of the main view (`keeps_draft`). Otherwise what came from outside (D135) is worked out first, against the scene as it was recorded before the drag. Then the drag is recorded, and then what came from outside on top of it, so both are in the history and the newer one is in force. Worked out after the drag, the file that the person did not touch would differ from the scene and look like somebody's work, which would take the drag back again. `specs/scene/SceneStart.tla` checks this order with a stop between any two writes.

## D118: The scene's proofs run on their own, over lists of four

They take four minutes where the app's others take seconds (`scripts/scene.sh`), so the build runs them when a file they read has changed. A list that grows costs the prover more than the rules do, so in the proofs a list has room for four and a name is one byte. Of 32 mistakes put into the code on purpose, they caught all.

## D119: A project opens on a full disk, and what it could not record is written first when there is room

The drag that the app was stopped in, the first change of a project, what another program did and contents that the disk had no room for are kept in memory and written before the next record. Until then the drag stays on the disk as it was saved, so a second stop does not lose it. A drag that finds the disk full while the project is open is recorded first by the next thing that anybody asks, an agent and the finger on another control included, because no hand is there to lift again. Only the table of rights does not wait for it: an agent can be stopped on a full disk. Refusing to open would keep a person from looking at a project, or exporting it, until they had made room.

## D120: The core refuses a value of the wrong kind, and any word about whether the first item is there

The line of events only grows, so a wrong value would stay for every later reader to cope with. The first item is there while the project has a starting file, and shows that file (`Register::takes`).

## D121: What a look read decides whether it is worked out again

The engine records what each task read and what it was told (`core/src/protocol/scene/build.rs`). A stored answer is used when every value it read is still the same, so a change that leaves a file's controls as they were stops there. The proofs say that a look from the store is the look that working it out anew would give. In random edits of 450 steps, every look was the same as one from an empty store, with 129 kernel runs in place of 3,600.

## D122: Running an assembly is one task

The design gives each part's model a run of its own. The assembly kernel opens its stage and runs the parts in one go, and it keeps each part's plan in memory by what that part read. So a change to one part runs that part and composes the stage again. After a restart the stage is not split, and one change runs every part once.

## D123: An item's parts are listed from the root of its file, and the root's own place is told beside them

The place of an item stands for what its file gives its root. With the two apart, moving an item changes no list, builds nothing and runs nothing. A root that flattens space has no way back, so its parts keep it in them.

## D124: Facts are one file for a key, eight for a key at most

A key is a project's own, because most projects have a `main.scad`. Shapes belong to every project, as before. What leaves memory first is on disk already, then what waits is written, and only what cannot be written is dropped, first what nobody sees. The same function decides in memory and on disk, and the proofs are about that function.

## D125: What went wrong for a reason outside the model is not kept

A panic, a stop, a file that could not be read and a lack of memory say nothing about the model, so the next look tries again. A mistake in a script is as wrong the next time, and is kept. Replicad now tells a lack of memory apart. A step of OpenCascade that catches it inside and answers something else still looks like a wrong model.

## D126: An export of several items is whole, or it is an error that names the item

A file for a printer must not lack a part without a word. STL, 3MF and OBJ join the parts of all items. USDZ holds each item in its place, with what stands under the default prim of its file. When the file draws anything beside that prim, the export is an error that names it. STEP needs a single exact model that nobody has moved. A single item that is as its file has it gives the file that the model alone would.

## D127: Two things of the design are still to come for building

The design has each control say which files it was read from, for an agent that sets it. That comes with the agent's tools. It also has the live scene written into the project as a layer, which comes with the surfaces.

## D128: The step for what the surfaces show is proved by taking it through every state of a small scene

`Surfaces::step` (`core/src/protocol/scene/surface.rs`) is lists of surfaces, items and shapes in each other. Kani did not get as far as solving it in four minutes, even with room for two in each list. So Kani proves the rules it calls, for one item from any state, and `core/proofs/reach` runs the step itself, from the start of a small scene, through every state that it can reach. Counters are compared by their order only, so the states are finite in number and the run covers histories of every length. It says nothing about a scene with more items, surfaces or meshes than the six in it. This is what TLC does for the models, on the source that the app ships.

A mesh can also come from elsewhere: another project of the device writes to the same folder. No surface is told. It is noticed when a build would begin and finds nothing to make. Then every item that wants a shape that is there now takes it, as at the end of a build, and the next job is chosen again. The sixth scene has such a mesh.

## D129: The owner's store takes part in the step

The design had the step answer which facts to write, to drop and to put on the graphics card. The order of these matters: a shape that was just taken has to reach the card before the store may throw it away. So the step calls the store in that order (`Owner::hand_over`, `make_room`, `take_off`), and the proof has a store that stops the run when a call comes at the wrong time.

## D130: The graphics card says which meshes it refused

The design had it name a shape. The step would then guess which meshes of that shape are missing, and the store may have thrown them away by then. Now every lane gives back each shape with a refused mesh. A build that was told such a mesh is there ends with its shape incomplete, and is treated as one that was stopped.

## D131: A build that ends without its shape was stopped

The step does not need to be told how a build ended. When a mesh cannot be made, the store says so. When one is still missing, something outside the model went wrong, and the item gives the shape up until its next look or until another build completes it.

## D132: The view of a scene runs no kernel, and a build reads the version that its look read

`SceneView` (`core/src/scene_view.rs`) joins the step to today's engine. Each call answers at most one piece of work, which the owner runs on a thread of its own and hands back. The calls can read files of the store, so they stay off the main thread. By the time a build begins, the surface may read another version. So each look keeps the version it was a look at, and the build of its shapes reads that one.

## D133: The app holds one object for a project's scene, and runs its work elsewhere

`SceneHost` (`core/src/scene_host.rs`) has the log, the engine and what the surfaces show. Every call answers at once, except for the disk, and leaves at most one piece of work to fetch, which runs on a thread of its own. So a change never waits for a build. It decides nothing itself. In random runs of 500 asks, with drags, agents, and closing and opening again, its files, values, Undo and Redo were those of a plain list of versions. Its drawings had the same meshes, colours and warnings as today's engine gives, with places and bounds the same to within rounding.

## D134: A surface is still drawn from one list of parts

The viewer, the room and the pictures all read a `Build`. `core/src/scene_draw.rs` makes one from the shapes that the items draw, each where its item stands. The parts of every item but the first have its name in front, because the app finds a part by its name. Only the first item has handles so far: a handle names a value, and does not say whose.

A thing can be given a finish of its own (`SceneTrait::Finish`): a colour, how metallic and how rough. It covers every part of the thing, builds nothing and is one step of Undo. A number outside 0 to 1 is refused and not pulled to the nearest end, because whoever sent it meant something else. A picture on a finish is drawn and exported already, but cannot be given yet.

## D135: What another program did to the plain files comes in as a change

The design lets the log win whenever the plain files differ from it. But a person can go back to an older version of the app, which knows only the plain files, and work there. Their changes would be gone without a word after the next update. So the scene keeps a list of what it last wrote to the plain files. When a project is opened and they differ from that list, the differences land as one change that Undo takes back. Before they are written again, the version that is about to be written is added to the list, and when all are written the list is made anew. So a save that was stopped leaves both, and a value that is in neither came from outside: half a copy is never taken for somebody's change, and somebody's change never for half a copy. A save that failed leaves the app without knowledge of what the folder holds, so the next one hands over everything the failed one touched.

The list also names the version it was written from. When the log does not hold that version, or one that was begun, it has lost its end, to damage or to an older backup, and the plain files know more than it does. Then everything in which they differ from the scene comes in as that one change. The same holds when the list itself is missing or damaged: what the files say is compared with the main view as it is recorded. A new list that says so is written before anything else is recorded, or a stop right after that would make the project's own older files look like somebody's work at the next start. Every opening ends by writing down what the files hold then, also when nothing came in.

A file of the scene whose content cannot be read is not a file that is gone. A copy never removes or replaces the plain file then, and when the plain file still has the bytes that the scene names, they become the content again.

## D136: A change that changes nothing is not recorded

A step that changed nothing would make the next press of Undo seem to do nothing, and turn Redo off. So `step` leaves out each value that is there already, after everything else has been asked, and answers "unchanged" when none is left (law H45). It was first done in `SceneHost`, outside the proofs.

## D137: The open project is shown before its scene has answered

A change is on disk before the scene answers, and that wait does not belong on the main thread. So `ModelDocument` takes a change at once and hands it to the scene's owner (`App/Model/SceneKeeper.swift`), which does everything in the order it was asked. What the scene says wins. After an Undo, and after a change it could not keep, the document reads the scene's page. Undo is the only call that waits, because nobody but the scene knows what was there before.

## D138: The old engine still reads the controls and measures

`SceneHost` can do both. But the assistant's checks measure models with values that nobody set, and the controls are read on the main thread while somebody types. So an open project has both, and they share the memory that is proved for one: a quarter of it for the old one. A file is made by the scene, because the old engine knows the first item alone.

The controls are read with the choices of variants that are in force, because a variant can bring values and joints of its own. So a change made with one of them says that it read those choices too. When somebody else turns the variant meanwhile, the change does not land on a control that is not there any more.

## D139: What a change was worked out from can be the list of the items

Two agents that each looked at a scene with only a dollhouse could put a vase and a candlestick in one spot, because nothing either of them had read was changed by the other. So `Register` has `Items` beside the registers. It can be read and never written, an event keeps it among its reads, and taking an alternative in asks for it as for a register. What was seen of it is said as the registers that put an item in the list, so the answer can name those that differ. `SceneHost::propose` also reads, for everything an agent says about an item, that the item is there.

## D140: A new thing is measured before it lands

Where a candlestick has to stand depends on its own size, which nobody knows before it is built. So an agent's camera (`SceneHost::open_camera`) reads a version with the change that the agent means to propose laid over it. It draws nothing and records nothing. `SceneHost::spot` then gives the place for the same change, with what that was worked out from. Then the thing lands in its place in one change, with its shape built already. The rule for the place is `free` and `stand` (`core/src/protocol/scene/landmarks.rs`), in whole micrometres, to which the box of each shape is rounded. Rounded outwards instead, two things that touch would overlap by one, and a place right beside a thing would count as taken. Boxes lie along the scene's axes: a thing that is turned by 45° gets more room than it needs.

## D141: A camera that draws nothing takes the boxes in the step that builds the shape

The step let such a camera count as drawing a shape without handing it anything, and the store could throw the shape away in the same step. `Owner::measure` hands it over before the store makes room, and `core/proofs/reach` stops when that comes too late or not at all.

A picture has a camera of its own as well (`SceneHost::open_picture`). It reads one recorded version, so what the person or another agent does while it is being built changes nothing in it, and it never shows an older shape in place of one that cannot be built: that thing is left out and named. The app takes the picture once the camera's drawing is settled.

## D142: The assistant says what stands beside what, and never where

The tool `place_beside` takes a name, a side and a gap. The app builds the thing where nobody sees it, finds the place and lets it land with its shape, as one step of Undo (`ModelDocument.place`). A model that writes coordinates has to guess how large both things are, and a thing that shows up in the wrong place and is moved afterwards is what the person would see. When something changed between looking and landing, the app looks again by itself, three times at most. An error in the new file comes back with its line, and nothing lands. Each agent proposes under its own name (D260).

The tool `change_thing` gives a whole thing a colour, a finish or a name, or takes it away, and the person does the same in the parts panel, where the things are listed once there are two. It writes to the scene and to no file, so a file that two things share stays as it is. A thing that is taken away leaves its file behind, because another thing may show it. The first thing can be taken away since D263.

## D143: What stands in the room stays where it is

The room put the model down again after each change: on its lowest point, and over its middle when it had grown away from there. With one model nobody noticed. With two things, a candlestick beside the dollhouse would shift the dollhouse, and a thing that hangs lower than the rest would lift it. So the room keeps which point of the scene stands on the floor from when it is set down until somebody presses Place again. The price is that a single model that grows downwards grows into the floor.

## D144: Whatever the person asks names the view they saw

The screen and the owner of the scene run on different threads. An assistant can take an idea in while a touch on that idea is on its way, and the owner would then put the touch into the main scene. So `Ask::Hold`, `Ask::Move` and `Ask::Lift` name a view, as every other ask does, and the owner never fills in the one in front. When the work in that view has ended the answer is `Closed`, whatever else the ask names, and the app drops the touch. A hand still comes down only in the view in front, because the app shows what is under it there and nowhere else.

## D145: Views and agents have names in the log, and no rule reads them

Three ideas that cannot be told apart after a restart cannot be chosen from. A record that starts a view says who started it and for which message, and stands in one frame of the log with the name that people read. An agent's name is written when it is admitted. The names are kept beside the state and not in it, so `step` cannot decide anything by one. An agent that was admitted may only look until it is granted more, for each view apart or for all of them.

## D146: A row of the history is one step

`run_below` finds the rows one below the other: the changes that one press of Undo takes back, and at the bottom the change that opened the project. A press is no row. It changes whether a row counts, and it always changes that for a whole step, which `a_press_marks_whole_steps` proves. In random runs of 400 asks over up to twelve views, with drags, agents, takings in, and closing and opening again, the views, the histories and the pages were those of a plain list of versions.

## D147: A look at another version is known to the host and to no rule

`SceneHost::look` turns the screen to a version. The page then says that it is a look, with Undo and Redo off, and the app switches its controls off. The rules are not told, because a look changes nothing. Whatever turns the screen to another view ends the look. Agents do not read the page on the screen but `SceneHost::page_in`, which is a view as it is recorded.

What an agent sees drawn is a surface of its own, from `SceneHost::open_surface_in`. It stays with one view, whatever the person turns to, and shows nothing that their hand has not let go of. So several agents can each see the idea they work in while the screen shows another. The shapes are shared: what two ideas have in common is built once.

## D148: The history is a panel, and a look lives as long as it is open

A step, an idea and what can be done with them stand in one panel, opened from the project's title, so that the model stays in sight above it while the person taps through the steps. A tap looks and changes nothing. While an earlier version is on the screen every other control that changes the model is off, and only the panel has the way back, so closing it ends the look. What the person says ends it too: words are about a model that can be changed. An answer in the conversation keeps the version it was about, and its long-hold menu shows that version in the same panel.

A picture that an agent took keeps the version, the side it was taken from and the box that filled it. A tap on it shows that again in the viewer, cut open in the same place, with everything else as in any look.

An idea is what the design calls an alternative. A step that an agent made is titled with the words of the message it was made for, because those are what the person remembers.

## D149: The assistant goes through the history with a tool

Until D260 the screen had to stay with the idea that the assistant worked in.

With the tool `history` the assistant lists the steps and ideas, goes back to a step, starts an idea, goes to one, uses one and puts one away. What it does next lands in the idea it went to. The screen goes along while it shows what the assistant works in, and stays where it is once the person has turned to something else. Several agents at once do not get the tool, because one of them would take the others along. In a conflict the assistant is told to ask, since only the person may use an idea over what they changed themselves.

What another device made lands in the main idea, whatever is in front, because the project's files and the versions that are sent (`libs/git-engine`) are those of the main one. It is one step, which Undo takes back. The folder `.scene` is in no version: every device keeps its own steps and ideas, and things that stand beside the first one, so far, stay on the device they were placed on.

## D260: Each agent works in one idea, whatever is on the screen

A request is about the model that the person sees when they make it, and its work goes on in that idea to the end. So an agent reads and writes a page of its own idea (`ModelPage`), as it is recorded, and the person can look at any version, turn to another idea or start one meanwhile. An agent that is started works where the one that started it works at that moment. Two agents can so change the same line, each in its own idea.

What an agent goes by is one reading of that page from beginning to end: the texts, the values and the shapes of one version. What was measured belongs to that version, also when somebody changes the model while it is measured. Each landing is counted by itself, in the order of the scene, so "changed since you read it" is never guessed from what the screen shows.

The scene knows each agent by a name of its own, and one that was started may change its own idea only (`SceneKeeper.seat`). When its work ends it loses that right too, so nothing it asked for before lands afterwards. The assistant keeps the right to all of them, because the person asks it to start, use and put away ideas.

The panel of the history says who is at work in which idea. It no longer locks anything.

## D261: Work goes on where the idea went

The person can use an idea or put it away while an agent works in it. The work then goes on in the idea that took it in, or else in the one it was started from, and further up while that one has ended too. `goes_on_in` finds it, and `work_goes_on_in_a_view_that_is_open` proves that it is always one that is open. The agent has seen nothing of it, so its next change is refused and it reads the model first. A change is never carried over by itself.

An agent whose change meets the person's hand waits for up to 20 seconds until the hand lifts, and then asks again with the same change. Only after that is it told of it.

## D262: A message keeps the version and the idea it was about

An answer keeps the version after its work, and what the person says keeps the one before it. Both keep their idea. "Show the model as it was" is in the long hold of either, also in a thread, and turns the screen to that idea first while it is open, so that the person can go back or start from there. It is not offered when the scene does not have the version: a conversation can come from another device, or from a copy, without the history it was held over (`SceneHost::missing`).

## D263: When the first thing is taken away, the next one takes its place

A project starts with a file, and the first thing shows that file. So taking it away is one change: the project starts with the file of the thing that is listed next, that thing's name, place, finish and values become those of the first, and its own entry goes. Nothing moves and nothing is built again, because shapes are named by what they are made from. `SceneHost::without_first` works the change out and `moves_up` says where each part of it goes, which is proved to give each a place of its own. The last thing cannot be taken away. After that the first thing goes by a name of its own, and no longer by the project's.

## D264: Each thing has its own sizes, and the person adds things by hand

A thing's values belong to it and not to its file, so two vases from one file can have two sizes. The list of the things opens each to its sliders, and `change_thing` sets the same for the assistant.

"Add" in the parts panel puts in another one like a thing that is there, a file of the project, or the model that another project starts with. The files of another project are copied: one file under the project's name, and several into a folder of that name, because they name each other by path. Other things that stand in that project's scene do not come along. The new thing stands right of the last one, and on another side when there is no room.

A thing whose file has a mistake keeps its last shape. Beside others it is drawn nearly grey and its row says that it shows an older shape, because the words about the mistake alone do not show which one is meant. One thing alone keeps its colours: the card over the bar already speaks of it.

## D265: Ideas are compared side by side, to one scale, and one is kept

Going from one idea to another shows one at a time, and a difference of a few millimetres is not remembered from one screen to the next. Compare, beside the heading of the ideas once two or more are open, puts the main model and every open idea on one page. All are framed by the box around all of them, so what looks larger is larger, and one finger turns them together. Nothing can be picked or worked there: the page is for looking and choosing.

Keep takes one idea in where it was started, and puts the others away that were on the page. Those that the kept idea goes into stay, and so does an idea that was started meanwhile, because the person has not seen it. Keeping the main one only puts the others away. If the idea and what it goes into changed at the same place, nothing is done before the person has been told what, and one Undo brings theirs back. Ideas that are put away stay in the history.

`compare_tiles` shares out the window: every model is as large as it can be with all in sight, and from the point where that is too small to see anything the page scrolls. `passed_over` says which ideas are put away. Both are in `compare.rs`, and the proofs say that no tile is ever smaller than can be read, that no other arrangement shows the models larger, that nothing unseen is put away, and that what is left of what was seen is one line from the main model to the kept one.

The assistant opens the page with the tool `show`, and waits for the person to choose. While somebody works in one of them nothing can be kept, because that work would be lost or go on somewhere else.

## D310: A picture has a place of its own, which the next one can start from

An agent could look from ten named sides only. To see the hinge of a lid from a little higher it had to take what a side happened to show. Now the place of a camera is numbers: where it looks, from which side, how wide, where the model is cut open and what the rest is faded for. `look_at_model` still begins with a named side, a part or a whole thing. From there the agent gives the number of an earlier picture and says only what is to change: turn, come closer, look at a point, move the cut. It never works out where a camera stands.

The half that a cut takes away is always the one before the camera, or the cut would not be seen. `aim_side` says which that is, and an ask to cut along the line of sight is refused with words. Angles are whole hundredths of a degree, so the same picture can be taken again. `aim_sight` works out the whole place from what an agent asked for. Proved: it is always a place that there is, a cut is the one that was asked for, and an ask that changes nothing gives the same picture (`core/src/protocol/aim.rs`).

Every picture is one line in the file `captures` of the scene: its number, its version, its place, what was asked for, by whom, and the hash of the picture. Lines are only added. A picture that could not be written down is shown without a number.

An agent waits for a picture a minute at most. After that it is told what is still being built and can do something else; what is built stays.

## D311: A value that an agent sets goes by the files it was read from

An agent sees a slider with its value and its ends. While nobody has set it, all of that comes from the model's text. So when somebody else has changed that text, the value the agent chose may mean something else, and the change is refused and the model shown again. Each control says which files it was read from (`Parameter::read_from`): the model's own, and in an assembly every file that says something of the part or the joint. A value that was set before goes by itself and by the choices of variants, as it did, so an edit to the text does not stop it.

## D312: The scene is written into the project as USD, and never read from there

Where things stand, their finishes and their sizes are in the scene's log, which only this app reads. A project with several things, or with one that was moved or painted, therefore has `.tau/scene/scene.usda` too: a prim for each thing, with the project's own file as its payload. A thing that is an assembly gets a small layer of its own over its file with its values in it, because a value from outside would not reach a part that is there twice. Pixar's library opens it. It cannot draw the parts, whose model files only we can read; the export has those as shapes.

It is written after each save. A mistake in a file leaves the last one there, and the save counts all the same. Versions in Git do not hold it yet.

## D313: A trial reads a version's parts from one camera

To try how a scene falls or moves, whoever computes it needs every part with its shape, its place and its name in the USD stage. All of that has to be of one version, while the person goes on. So `SceneHost::trial_parts` answers for a camera that was opened with `open_picture`, in the order of its drawing, and `Motion.swift` can move the same parts on the screen without changing the scene. It answers only once everything is built and nothing lacks a shape, because a trial without one of the things would look right and be wrong. `live_layer` of the same version writes the stage in which the prims are found. Nothing here writes into the scene: what the person keeps of a trial is an ordinary change of places and values.
