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
