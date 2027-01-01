# The parts warehouse

Parts that a person buys or makes, such as a screw of a standard, a bearing or a board. Each is described once, with what it can be set to, and placed as often as somebody likes. A wrong value is refused by name.

The rules are in `core/src/protocol/part_*.rs` with their proofs, the statements for any size in [`specs/warehouse-lean`](../../specs/warehouse-lean/README.md), and two devices with one project in [`specs/warehouse`](../../specs/warehouse/README.md). The library is in `content/parts`. A person adds parts from the catalogue and sees there what one comes in (D745 to D749), and the assistant finds and places them (D741 to D744). The core takes, updates, drops and puts back parts, brings two lines of work together (`core/src/warehouse/store.rs`, `core/examples/warehouse_store.rs`), and checks and builds a project that references one.

D701 to D760 are for this subject. The first of them follow the parts of the design: what a project holds (D701 to D709), what a part takes (D710 to D719), and what is done with parts (from D720).

## D701: A project names a part by its content, and keeps a copy of it

A project says which part it added with a pin, a hash of that part's files, and holds exactly those files. A name alone fails when the library moves on, because the same project then builds something else. A copy alone forgets what it is a copy of, so nobody can update or check it. TLC shows both faults, and that the two together have neither (`specs/warehouse`). The project stays whole, as with real things (D352).

## D702: Every package lies at `parts/<library>/<part>/`

It is a flat folder with a datasheet, `part.usda`, and its models. It points at another package only as `../<part>/` or `../../<library>/<part>/`. So the same bytes work in the library, in a project and on another device, and the pin can be over the bytes.

- **A name** has small letters, digits, `_` and `-`, starts with a letter or a digit, and has at most 64 of them (`part_pin.rs`). It cannot be read as a path, and no two names differ only by a capital, which is one folder on a phone.
- **The app's library is `rev0`, and a project's own parts are `own`.** Any other library gets its name once, from the address it was first added from, and the lock file keeps it. A new version of that library keeps the name.

## D703: A pin is the SHA-256 of a list

The list has a line for each file of the package, with its hash and its name, and a line for each package it needs, with that one's pin. The lines stand in the order of the names. So one pin names a part with everything in it, and a chip that changes under a board changes the board's pin. That the list tells its lines, and that the order of reading does not matter, is proved in `Pins.lean`. Packages never need each other in a circle, because none of them could have a pin.

## D704: The lock file has one line for each package

It is `parts/lock.json`. The line of an added package has its pin, its list, and the number that its library had then. Everything a line needs has a line too, which is what keeps a build inside the project.

- **A project holds one version of a part.** If another part needs an older bolt, adding it is refused with the name of the bolt. The person can update the one or make the other their own.
- **A part of the project's own has no pin.** Its line says what it needs by name, and it goes by whatever version the project holds. With a pin it would be lost when two devices meet, or it would keep the chip it needs from ever being updated. TLC shows both (`mistake-own-pinned`, `mistake-own-freezes`).

## D705: A build reads the project and nothing else

It asks neither the library nor the network. A project then builds offline and on another device, and gives the same. It takes a copy only if the list in the lock file hashes to the pin and every file hashes as the list says. A lock file that was changed together with a copy is found out as well.

## D706: An update of the app changes nothing in a project

A finished model must not change by itself. The app offers a newer part, and taking it is one change that can be undone.

- **Only what was asked for changes.** What the project lacks comes along. If something else that it holds would have to change, the change is refused and names it, and the person can ask for both.
- **Nothing goes back.** The offer comes only when the library's number is higher than the one in the lock file, and no app writes a held package from a library with a lower number. Otherwise two devices with two versions of the app would take back each other's updates for ever. A pin cannot tell which of two contents is newer.

For one line of the lock file this is in `part_plan.rs`, and for whole projects in `specs/warehouse` (`OnlyAsked`, `NeverBack`).

## D707: A copy that somebody changed is not built

The app says so and offers two ways out. **Put back** gets the pinned files from the project's history, its saved versions or the library. **Make it yours** copies the part to `parts/own/`, points the chosen things at the copy, and keeps its author and licence. It copies and does not move, because a board may still need the chip as it was. Two copies of one project that differ without a word are what all of this is there to prevent.

## D708: Only the warehouse writes in `parts/`

The person's own parts in `parts/own/` are theirs and the assistant's to write. The copies beside them are not. The check stands where a name is let through, because one that stands where files are read comes too late. Capitals make no difference to it, as `Parts` and `parts` are one folder on a phone (`part_guard.rs`). A path that goes through a link is refused as well.

## D709: Who made a part, and under which licence, stands in the list of parts

There is no file of notices. An export is one file and a link is a version in Git, so nobody would find one.

## D710: A datasheet declares a size as an assembly does

`tau:part:params:length` has a unit, both ends and a step under the same keys as any size in an assembly (D470, D476), so the sliders, units and formulas of the app read it as it is. Two keys are new. `choices` lists the numbers there are, such as the lengths of a standard. `role = "fixed"` marks a size that the part sets itself, such as the head that goes with a thread. A format of our own would have to be kept in step with the app's by hand.

## D711: What exists is a choice, and a choice is never typed

A thread, a material or a length class is a variant set of OpenUSD. It is a table that every reader of USD already puts together: with M3 come its head, its pitch and the lengths there are.

- **Sets stand side by side** if every combination exists. One lies inside another, one deep, if it exists only for some. What is more tangled is one choice whose labels name the combinations.
- **A value that is written for a choice is refused,** unless it only repeats the label. A label typed beside another variant would order one part and build another (`part_datasheet.rs`).

## D712: A rule between sizes stays in the model, and a part has to keep it

“The hole is inside the washer” is a rule as in D474, and the app works it out before it builds. In a person's own model a typed value may break a rule. A part of a package that breaks one is not built, because what is ordered has to exist.

What no rule in the text can say, a model refuses when it runs, in one form: `unfit bore: The hub is thinner than the bore`. A script throws it and OpenSCAD asserts it. The app names the parameter and shows the words. If the part has no such parameter, or a model fails in any other way, that is a mistake in the model and is told as one (`part_refused` in `part_model.rs`). A case of a part is refused for `unfit` with the words of the rule, or with the parameter that the model names.

## D713: The warehouse has no rule for numbers of its own

A size is whole millionths of its unit, as everywhere in the app (D471). So two equal bolts compare as equal, and one reader says what is a number.

## D714: A part with a wrong value is not built, and says what is wrong

Every fault is named with the size it is about, and the rest of the model still builds. A missing bolt is seen, and a wrong one is ordered.

- “Lid screw: with thread M3 the length under the head goes from 5 to 30 mm. It is 35.” Where only some numbers exist, the nearest on both sides are named. The warehouse never rounds.
- **A size may follow the project's by a formula** (D476). What counts is the number that comes out. A formula that gives none is a fault like any other.
- While a choice is wrong, only the choices are named, because what the sizes are held against is not known yet.
- **What a part is held against is read from its package alone,** on a stage that has no other file of the project (`warehouse/datasheet.rs`). So a project that writes wider ends beside its value changes nothing. The uses are found and checked in `usd/used.rs`.
- **The names in a formula are those around the part, never the part's own.** A project with a shaft `d` means that shaft, and nobody sees that the pin has a `d` too.
- An export refuses a model with such a fault. A file for others would have lost a part without a word.

A person's own model keeps the freedom of D474.

## D715: The model repeats only names, units and first values

A model declares its sizes the app's way (D473), so that it is read and edited like any other. A part gets into a library only if its model and its datasheet agree on them. Ends, choices and the words for a person are in the datasheet alone.

## D716: A project may say only a few things about a part it added

OpenUSD lets any file overrule anything in another. So there is a list of what is allowed, and everything else is refused: where the part stands, what it is set to, whether it is shown, its colour, notes, how a trial holds it, how it is made and where to buy it. Inside the part only colour and notes are allowed. Each has to stand where the project brings the part in, and not in some other file.

A formula may drive a size of the part and where it stands, and nothing else. Of what a datasheet says about a size, a project may write no word: not the ends, not the unit, not the numbers there are. A file that moves prims to other places cannot use parts, because a part could be emptied that way.

A list of what is forbidden was tried first and did not close every way in. That this one does is proved in `Compose.lean`; `part_seal.rs` has what may be said inside a part. It holds for a project, for a person's own part and for a board in the library alike.

## D717: A part gets into a library only if every combination of its choices is sound

At most 1,024 combinations are looked at, one by one. Under each, every size has a value that fits, the part has a weight or a material on every shape, and its name on an order can be written out. Nothing is declared twice, its units, its materials and its category are ones that the app has, and it keeps D715 and D716. So whatever the check of D714 lets through fits.

## D718: A part made of parts points at them

A board places the radio chip in its own datasheet, with what the chip is set to, and a choice of the board can switch it off. This is what OpenUSD does already. A part that only holds others and has no shape is not made: a battery holder is a part, and the cells are placed beside it.

## D719: What a part says about itself is written once

It stands in `part.usda`, the datasheet. The JSON that the assistant reads, the list of parts and the index of a library are worked out from it. What people and the assistant see of a choice is its label, such as M2.5. OpenUSD takes no dot in a name, so the file has `M2_5`, and `part_pin.rs` turns one into the other.

The index is `library.json` (`core/src/warehouse/index.rs`). It has the pins and the words that a part is found by. It is written when the app is built and is not checked in, so two changes that each add a part never touch the same file.

## D720: The list of parts goes by what a part is, and not by its shape

A line is one package at one pin, made in one way, with the same values for everything it can be set to. Two bolts of the same size are one line, however they were written. What is bought is a line, and what is in it is not listed. What is made is a line, and what is placed in it is listed too: nobody buys the chip on a board they buy, and everybody buys the bolts in a bracket they print (`part_bom.rs`). What is no part of a package is still told apart by its shape (D211).

## D721: Every project is a library

What a project has in `parts/own/` can be added to another project of the same person, or from a link. It gets its pin then. Only what was asked for and what that needs is fetched, and at most 200 files, so the limit is on one change and not on how many parts somebody has.

- **The library is named by the link without its version**, `git~tau-<project>` or `git~github-<repository>`, so a later version of the project updates its parts and does not bring them a second time (`link_source` in `link.rs`).
- **Its number is how many versions led to the one that was added from**, on every line of its history. A later version has all of an earlier one behind it, so it has a higher number on every device. Tau's answer to a link has one version and no history. What the person asked for goes in then, after what is held (`link_number`).
- **A part has to stand without its project.** One that names a file outside its folder and outside other parts is refused, because that file does not come along, and so is a datasheet that no library would take (D717).
- **What it needs comes as that project holds it.** If this project holds another state of the same bolt, nothing changes. The app says what needs what, and offers an update on the side that is behind, or an own copy of the bolt that is here (`link_remedies`).
- **A copy that calls itself the app's is held against the app's library.** With the number of this app's library and another content it was made by somebody else (`link_copy_ok`). An older or newer state cannot be checked like that.

## D722: A part is found by its words, without a model

The assistant turns “the little screws for a Pi” into “M2.5 socket head screw” before it asks, so the search only has to count words. A word in a part's name counts three, in the label of a choice two, elsewhere one, and the beginning of a word half of that (`part_search.rs`). The bar is the right part among five for 95 of 100 questions that whoever wrote the search has not seen. That is measured and not proved.

Many parts answer “M3 screw 12” with every word. Among equals the one that has a whole name in the question comes first, and then the usual one of its kind, which its datasheet says with `tau:part:usual`: the socket head cap screw, the hexagon nut, the plain washer. A kind has one such part at most, and only where people mean one when they say no more.

## D723: Categories are a fixed list of two levels

A part with another category is not let in. A list that grows by typing errors cannot be browsed.

## D724: The generic shapes of `packages/warehouse` are where some models start

Only their geometry is used. They claim no standard, and their sizes are nobody's.

## D725: A part is held against numbers that do not come from its model

Each number of a datasheet is read from two public sources that do not depend on each other and agree. Both are recorded. A size that only one source has, or that two give differently, is left out of the part. The expected size and volume are worked out by hand. A model checked against itself is always right.

## D726: Data for training holds our own parts only

It has the datasheet and the model of a part, the values, what the app measured, the STEP file that the app wrote, and values that were refused with the reason. Nobody else's files are in it. Each record says where it is from, so that other sources could be told apart if that ever changes.

## D727: A part may have models in several languages

A device builds the first that it reads, in the part's order, and says so when it reads none (`part_model.rs`). The datasheet says what the part is, so a new kernel is a new file and changes no project.

`string[] tau:part:models` has the files in that order, and the payload is one of them. A part with one model needs no list. Every model declares what the datasheet does and passes the same cases, or the part does not get into a library. A file in a language that this device does not read is no error of the assembly: the part says which languages it has, and the rest is built.

## D728: The library comes with the app

It is a resource like the real things. A part's model is code, and code reaches a device only with the app (D12). Its number is the one in `content/parts/number`, which goes up with every change of a part (D706). The app's build number would offer an update where nothing has changed. No server keeps old parts. A project's own saved versions hold every one it ever had.

## D729: The real things become parts later

Until then both work. A thing that somebody changed in a project stays as it is and stays theirs (D352).

## D730: Code that several parts share is a package too

It has no shape, and a part needs it like any other. A model reads its kernel, `@taucad/params`, the files of its own package and those of packages it needs. Anything else would change with the app, under a pin that stays the same.

## D731: A part is placed as a thing of the scene or in an assembly's file

Placing one from the catalogue makes a thing of the scene, and an assembly holds prims. One function reads what either gives the part, and the check, the list of parts and the JSON all go by its answer. Two checks would drift apart.

## D732: Adding, updating or dropping a part is one change of the scene

So are putting back and making it one's own. The change has the copies, the lock file and what was placed, and it is whole or absent and undone like any other. There is no half of one to clean up when the app stops. That the scene's log writes a change whole is an assumption here: no proof covers it, and a project's copies are checked when it opens. Undo does not read the library, because the scene's history keeps the files. A part that something needs or that is placed cannot be dropped.

## D733: Two lines of work meet by groups of parts, and know what is placed

This is for two devices and for an idea that is taken in. Text is not merged under `parts/`. Packages that can need each other are one group. If one side changed a group, it is taken from there. If both did, the person is asked once and takes one side's whole. Taking single packages can leave a board with a chip that it does not fit (`mistake-naive-meet`).

What the joined scene uses is kept, even if the side that was taken had dropped it (`mistake-blind-meet`). The person's own parts are files like any others and are joined as those are. What stands beside the model is only on its own device, so a device knows what it has placed there and not what another has.

An idea with an open question is not taken in before the answer. Two devices go on with the cloud's side until then. Undo takes back either like any other change, and the parts are then as they were on this device. For one package the rule is in `part_meet.rs`.

## D734: The table of screws gets its numbers from the datasheets

`core/workshop/hardware.ts` tells a model how large a hole a screw needs. Two tables of one standard that are both written by hand drift apart. Once all seven parts that it covers have a datasheet, their rows are written from those, and the build fails if they differ. The other rows stay written by hand and are marked. Until then differences are only reported, because a table from fewer parts would lose rows that models use.

## D735: A weight that a part gives counts, and counts once

The shape of a bought part is an envelope, so its volume says nothing about its weight. If the datasheet gives a mass above nought, that is what the part weighs with everything in it, and it needs no material. Otherwise it is weighed as before (D337, D358). A shape with neither makes the total unknown and never nought (`Weight.lean`).

The mass is `physics:mass`, in the file's own unit of mass, and it counts in every assembly, not only in parts from the warehouse. The one given outermost counts. Its row among the weights has the name of the thing that gives it, and it takes as much as it weighs, whatever the design goal. The list of parts tells it only on a line that has all of its pieces, because it says nothing of one alone. A mass on something with nothing drawn in it is not counted, as nothing hidden is. Kani proves that the scales come to the same as the recursion in Lean for every tree of five things, and that a mass becomes the nearest whole microgram (`core/proofs/src/weight.rs`). `core/examples/given_weights.rs` weighs six assemblies, and each again after it was closed and opened.

## D736: The material is a choice, and how a part is made is said as in D613

A stainless screw is another line of an order than a black one, so a part that comes in several materials has a variant set `material`, and it is in its name on an order.

A datasheet writes `tau:part:made` with one of the five words of D613. A project may write another on a part it placed, because somebody may print a spacer that is usually bought. It is then another line in the list of parts. Bars, tubes and sheets are bought. A package with nothing but code (D730) has the word `code` in their place.

## D738: A person never reads the name of a file or of a value

They read what they called the thing, what the part is called and what the value is in words: “Lid screw: with thread M3 the length under the head goes from 5 to 30 mm.” The assistant gets the names.

## D741: The assistant has one tool to find a part, and places it with the ones it had

`find_part` searches, tells all about one part under the choices made, and lists what there is to buy and to make. `place_beside` takes a part and what it is set to. A file that names a part is written like any other. More tools would each need words in every request.

`look_up_part` beside it is for circuits. A board or a servo can be in both libraries: here as a body to build around, there with its pins and limits. What the thing is wanted for decides, each tool names the other, and only one of the two is placed. They stay two because they answer different questions, and a circuit would otherwise carry the words of the whole library.

- **A value that does not fit places nothing.** The answer has every reason by its name, with the values that there are, and the project is as it was. It is held against the datasheet before anything is built, in the way that the build does it.
- **In an assembly the rest stands.** A file with a part that cannot be built lands when something of the model is left, as with any other shape that is wrong, and the report names the part and the reason. When nothing is left it does not land, and the reason is the same.
- **A copy names the part, not another copy.** A prim that references the first screw has no choice of its own that could be read, so it is `sealed`. The guide says to reference the part again.
- **The copy in the project counts.** Once the project holds a part, its own datasheet is what is told and what is checked, also when the library has a newer one, because that is what is built (`part_door.rs`). Placing a second one updates nothing (D706).
- **`usda` in the answer is the text that places the part** in an assembly with these choices. The assistant copies it and has no name of a variant to guess. If something does not fit there is `refused` in its place.

## D742: Only what stands in an assembly can follow a formula

A thing of the scene has nothing around it, so there is no size that its values could go with. `place_beside` with a formula is refused and says where to write it. `find_part` takes the formula and has it in the text for the assembly.

## D743: A file that names a part brings it

What the assistant writes and what it needs from the library land as one change. If the library does not have the part, nothing lands, and the text stays as the assistant's draft. That holds for its own parts too, which can be made of parts from the library.

What was missing before is left alone. A project that lacks a part from an older app would otherwise refuse every other change (`part_is_brought` in `part_door.rs`). The fault is in each report to the assistant until somebody puts it right. When the assistant takes back its own change, the copy stays in the project, which does no harm. The person's Undo takes back all of it.

## D744: The guide for parts is with the tool, and is tried

What the assistant is told of parts is under `find_part` in the `guides` of `content/pack.json`. An app that does not have the tool leaves it out, so an older one is never told to place what it cannot. It says that it comes before the other guides, which still tell how to draw a screw. `core/examples/warehouse_door.rs` writes every text that the guide shows into a project and builds it.

## D745: A typed size is found with its size

“M3 screw 12” is the way people say it, and the fastest way from there to a screw on the model is one tap. So the catalogue does more than find the part. The words that are a choice of it, letter for letter, are chosen, and the plus of the row adds exactly what the row says.

- **What is typed stays, and sizes that are written as one word are read as two as well**: `M3x12`, `4X20`, `12mm`. A fan that is called 40x40 is still found by that.
- **A label counts when all its words were asked for**, the one with the most words wins, and a word is used once. A plain number is a length only where the part has one length to set, because else nobody knows which is meant.
- **Nothing is guessed.** What was not said is as the part has it, and the row writes the designation, so the person sees what they get before the tap.

`part_question`, `part_meant` in `core/src/protocol/part_page.rs`, proved in `core/proofs/src/part_page.rs` for texts of 4 letters and for three words against three labels.

## D746: The sheet of a part holds only what fits

A page that lets somebody put together a screw which does not exist would have to refuse it afterwards. So every state of the sheet is one that can be added (`part_fitting`). Another thread takes the lengths of that thread with it. A length that the new thread does not have goes, and the part's own stands in its place. Where a value is refused, the one before it stays, and a line says why. Proved: what is kept has no fault, is what was given, is all of it when nothing was wrong, and no choice goes that could have stayed. The proofs are for one set inside another, two choices and one value (`core/proofs/src/part_page.rs`).

## D747: A part that is not built says what can be done about it

The list of parts has these first, and the rest of the model is drawn. Each says why in a sentence, and has only the buttons that help (`part_remedy_helps`): _Choose again_, _Put back_, _Make it yours_, _Add again_ or _Update_, _Take away_. Proved: nothing is offered that cannot be done, a thing of the scene can always be taken away, and a copy that was changed can always be put right without that. _Put back_ asks the scene's history, then the library, and then the versions of the project, for a project that came from another device.

_Choose again_ opens the sheet of D746 with those of its values that fit.

## D748: An update is tried before it is kept, and one Undo takes it back

The project is built with the newer copies where nobody sees it. If anything that had a shape has none then, the update is not taken, and the person is told which thing it was. The checks of a project run after that as after every change, so a check that fails with the new state is seen on its page and is no reason to refuse. The row stays with _Undo_ until something else changes.

## D749: Two lines of work ask about parts, not about files

When an idea is used that has other states of the same parts, the person says for each group which to go on with, and is told what would be left without its part. The idea's is what is marked at first, because they came to use the idea. Between two devices the card with the two pictures stays the only question, and names the parts, since a picture does not show that a screw is of another state.

## D750: The pictures of parts are drawn by the app

The view `part-pictures` of `scripts/screens.sh` adds every part to a project as a person does, and draws it as the examples are drawn. It runs on a Mac when a part has no picture. The pictures lie in `content/parts-pictures` and not in the packages, so a better picture changes no pin. Where one is missing, a symbol of the part's kind stands there.

## D751: A person adds parts of their other projects from the catalogue

The first row of the catalogue leads to the projects on this device that have parts of their own, and to a field for a link. The parts of the chosen one are rows with a plus, which places the part and brings what it is made of (D721).

- **The project is saved first.** What is read is its newest saved version, so one is made of what it has now, unless somebody is in the middle of something there.
- **A part that is here already is placed as it is here** (D706). If it was changed there since, the row says so and has _Update_ (`part_goods`).
- **What cannot come says so before it is asked for**, when all files are here. Of a project on GitHub that shows after the tap, because only the files of what is chosen are fetched.
- **A clash has a button for each way out that was tried and goes**, with what comes of it below the reason: update the other part too, update it here first, keep both, or open the other project. Where nothing can be done here, that is said without a button (`part_tap`). What has to change here first goes into the same change, so one Undo takes back all of it.
- **Nobody knows what a project has that is only on another device.** It is listed once it was opened here, and a line says that.
- **Tau gives one answer for a version without parts and for one that is not shared or gone**, so the page names all three.

Proved: what is held can always be placed again, nothing is offered that is known not to come, something is said of every clash, and a button that adds was tried (`core/proofs/src/part_page.rs`). `core/examples/warehouse_remote.rs` presses each button and takes it back.

## D756: A part in a trial weighs what it weighs on the scales

An added part falls as one body once the project puts `PhysicsRigidBodyAPI` on it, and the mass is the one in its datasheet. A Raspberry Pi Pico W of four pieces with its radio chip is one body of 4 g. In a housing that is itself the body, it adds its 4 g to that, once.

The outermost mass counts here as well (D735). All pieces under it share it, each by its volume and its material, so the weight lies where the material is. USD gives a mass to a body, so a body has its own, and the search goes no further out than that. What is given around several bodies is shared by them (`core/src/world/read.rs`).

## D757: No part of the library has a joint in it yet

This was tried with a hinge: two leaves, each a part with a mass, a pin between them in the hinge's own datasheet, and a mass for the whole.

- **The joint travels.** Its two sides follow the reference, two hinges in one project turn by themselves, and each has its slider. In a trial a finger lifts one leaf and the other hangs from it. The leaves weigh together what the hinge gives.
- **Its position does not.** The slider writes where the joint is on a prim inside the part, and a project may say nothing there but colour and notes (D716). So the hinge is refused as changed from outside as soon as somebody moves it, and as a thing of the scene it is refused because no parameter has that name. A trial cannot keep where it ended either.
- **The whole hinge as one body is stiff.** `PhysicsRigidBodyAPI` on it takes both leaves into one body, and the app says that both sides of the joint are on the same part. Such a part has to be placed without it.

So a datasheet with a joint in it does not get into a library. What would open it is one more word in the list of D716, the position of a joint that the part has, with its proof in `Compose.lean`, and the same word for a thing of the scene. A person's own part may have joints today and its sliders work, because what a project says of its own parts is its own affair.
