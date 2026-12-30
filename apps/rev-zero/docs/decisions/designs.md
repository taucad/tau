# Decisions: what a model is designed for

## D257: A project says what its models are designed for, and that is a realistic product unless somebody says otherwise

The owner asked why Rev0 makes toy models. Nothing was broken. The assistant did what it was told: its first sentence said that it writes OpenSCAD and that many people print what it makes, its rules asked for simple solids and walls that print, and Auto sent ordinary objects to the kernel of simple solids. Teams began with stand-ins that nothing said to replace. One sentence spoke of quality, and none of materials, construction, fasteners or the sizes that real products have.

So printing is now one of three answers to a question that every request has: what is this designed for?

| Design      | What it means                                                                                   | Kernel while it is on Auto                        |
| ----------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Realistic   | Like the real product, built as that is built, in its materials. The default                    | Replicad                                          |
| 3D printing | Prints at home without supports, fits and works as printed                                      | The assistant or the small model picks, as before |
| Sheet metal | Cut from flat sheet and bent, with a flat pattern, so that a workshop can make it from the file | Replicad                                          |

It is chosen in the settings for every project, in a project's own settings, and in the composer's plus menu, beside the kernel (D576 amends this, which first kept it in sight in every composer). The choice is kept with the project. It does not change a model that exists: it counts from the next request on.

The rules for each design are in `designs` in `content/pack.json`, so they can get better without a new app. An app that is older ignores them. The assistant gets one set of rules and never all three, because rules that do not apply are what made the toys. What was about printing left the words that every request gets.

The person's words come first. Somebody who asks for a print in a project that is realistic gets a print, and one who picked OpenSCAD keeps it. `design.rs` in the core says which kernel a design leaves open, and two proofs hold that a design never picks a kernel it cannot be made in and never hides the guide its kernel needs.

That the models come out better was not measured with a model that answers, because that needs a sign-in to staging. What was measured is that the parts these rules ask for can be built.

## D576: What a model is designed for stands in the composer only where a new design begins

D257 kept the design in sight beside the assistant's model whenever somebody wrote. The owner found that it need not be there all the time, but wants it on the first page, where all projects are and a new design begins.

So the open composer names it there, and in a project and its threads it does not. "Design for" is in the plus menu everywhere, with the present choice under it, and opens the same list. The project's settings and the settings for new projects have it as well. A design that is added later comes into that list and gets no button of its own. The kernel still shows in the row when it is not on Auto.

## D253: Every project has files for sheet metal, standard hardware and materials, written in Replicad's own words

Replicad has no sheet metal and no fasteners. An assistant that has to work out bends, reliefs, clearance holes and head sizes each time gets some of them wrong, and a wrong bend cannot be seen. So three files in `core/workshop` are there in every project, as the library and the surfaces are, and a model imports them:

- `workshop/sheet-metal`: a base, flanges, lips, hems, holes and cut-outs on flat faces. It works in outside sizes. A bend is the neutral layer kept at its length, so the same part can be drawn bent, flat, or between the two with `fold`. The relief beside a tab, the gap where walls meet and the mitre of their lips come by themselves.
- `workshop/hardware`: screws, nuts, washers and the holes for them from M2 to M12, at the sizes of the ISO standards. Threads are left plain, because they cost seconds and are hidden in the hole.
- `workshop/materials`: colour, metalness and roughness of what products are made of.

They are plain TypeScript on Replicad's public functions, and use nothing of the app's. A person who takes a model elsewhere takes the file along.

What a press brake cannot make is said as a warning and not refused: a wall that is too low to hold, a hole in the way of a bend, a hole smaller than the sheet is thick. The assistant reads warnings after each build and corrects them. A person's workshop may do better than the rule.

The numbers for a bend are the inside radius, equal to the thickness, and a K factor of 0.44. They suit steel and soft aluminium bent in air. The workshop's own come first, and both can be given.

## D254: A part of an exact model shows its own finish

Replicad lets a shape say how metallic, how rough and how clear it is. The app read only its colour, so every exact part looked like the same matt plastic, and an assembly put that in place of whatever a part had said. Now the kernel hands on the finish, and an assembly changes it only where it binds a material.

## D290: Sheet metal is shared as the pattern a workshop cuts, in DXF

A workshop that cuts sheet asks for two files: the bent part as STEP, and the flat pattern as DXF, which is what the program of a laser cutter reads. Rev0 had only the first, and a flat part had to be made by moving a slider. Now "For a sheet metal workshop (DXF)" is under Share whenever a model is made with `workshop/sheet-metal`.

- **Where the pattern comes from.** A model gives `flat: metal` beside each sheet metal part. The file lays that part out whatever `fold` says, takes the outline of its upper face, and writes the edges as they are: lines, arcs and circles, never small straight pieces of a curve that was round.
- **What is in it.** What is cut is on the layer `CUT`. The middle of each bend is on `BEND_UP` or `BEND_DOWN` with its angle and inside radius beside it, and the part's name, thickness and number needed are on `NOTES`. A workshop turns the last three off for cutting. Several parts lie side by side in one file, and copies of a part count as one pattern.
- **What stops it.** A part that would lie over itself when flat, or in more than one piece, cannot be cut from one sheet, so there is no file and the message says why.

It is the form of DXF from AutoCAD 12, because every program reads that. It is in millimetres, and leaves words in other alphabets as codes. The writer is `core/replicad/js/flat.js`, beside the script that knows the model's shapes. An assembly has no such file yet, as it has no STEP file.

Two examples show what the designs of D257 ask for: a control box of two bent sheets, and a dive light that is turned, sealed and screwed together.

## D291: A model for printing is measured for what a printer cannot make

The rules for 3D printing ask for undersides of 45 degrees or steeper and a flat side on the bed. Whether a model keeps to them was left to a look at its picture, where an underside is what one sees least. Now each check of a model that is designed for printing also names:

- undersides flatter than 45 degrees with nothing below them. One that is held on opposite sides, as the roof of an opening is, may span 10 mm. One that hangs out may do so by 1.5 mm, which lets the foot of a 2 mm rounding pass;
- bodies that lie on the bed with less than a twentieth of the box around them, or 400 mm² for large ones. Those come loose.

At most five are named, the largest first, with where they are. They are for the assistant, which is told to correct them. They do not hold its answer back and the person does not see them, because somebody may want supports, and because a model that is shown put together is not printed as it stands. Each body is judged as it stands.

The two limits are in `design.rs`. Proofs hold that making an underside narrower, holding it on a second side or giving a body a larger foot never brings a new complaint. Walls that are too thin are not measured yet.

## D292: Models can also be designed for resin printing and for CNC machining

The owner asked for both. They ask for the opposite of what the other designs do, so each has rules of its own, beside the three of D257:

| Design         | What it means                                                                              | Kernel while it is on Auto                        |
| -------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Resin printing | Fine detail, thin even walls, holes for the resin to run out, one side for supports        | The assistant or the small model picks, as before |
| CNC machining  | Cut from a block, plate or bar, where a cutter reaches, with its radius in upright corners | Replicad, because a shop works from a STEP file   |

"3D printing" keeps its name and stands for melted plastic, which is what most people have at home. Its rules about undersides do not count for resin, where supports are usual and bevels only cost detail.

Each check of a model now also names what its design cannot be made with, as D291 does for printing:

- **Resin:** hollows that nothing leads into. Liquid stays in them and breaks the print later.
- **CNC:** the same hollows, places of 30 mm² or more that no straight cutter reaches, and sharp inside corners of 3 mm or longer. A place is reached when the way out of the model is free straight up from the face or along it, in the direction of an axis, of a hole or of a bent face. A corner is good when a cutter that does not stand along it gets there. So the corners of a pocket have to be round, and a step or an open slot may be sharp.

The parts of an exact model are judged one by one, because each is made by itself. Parts whose name ends in screw, nut, bearing or the like are bought and left out. How far a cutter has to reach, how thin a wall is and how a part is held are not measured; the rules speak of them. A turned groove is named although a lathe can cut it, and the text says so.

The check found real mistakes in the first versions of both new examples: a screw's seat with a roof over it in the bike stem, and craters of the keycap that were closed.

A project from a newer app may have a design that this app does not know. It then counts as realistic, and the project opens.

## D293: A design says how much material a part takes

What a part weighs depends on how it is made: a print is mostly air, and a milled part leaves most of its block on the floor. `material_needed` in `design.rs` answers with two volumes, what the finished part holds and what has to be there to make it. The weight is worked out from the first, with the density of the part's material, by the part of the core that knows materials.

| Design         | In the part                                      | To be there                                 |
| -------------- | ------------------------------------------------ | ------------------------------------------- |
| Realistic      | Its volume                                       | The same                                    |
| 3D printing    | Walls of 1.2 mm on every surface, and 15% inside | The same                                    |
| Resin printing | Its volume                                       | A fifth more, for supports                  |
| Sheet metal    | Its volume                                       | The box around the flat pattern             |
| CNC machining  | Its volume                                       | The box around it, 3 mm larger on each side |

These are estimates. A slicer counts brims, purges and its own supports, and a shop buys the next size of bar. Walls and infill are arguments, so that they can become settings. Proofs hold that a part never holds more than its shape or more than was bought for it, and that more wall or more infill never makes a print lighter.
