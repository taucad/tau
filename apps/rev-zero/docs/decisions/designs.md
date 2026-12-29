# Decisions: what a model is designed for

## D252: A project says what its models are designed for, and that is a realistic product unless somebody says otherwise

The owner asked why Rev0 makes toy models. Nothing was broken. The assistant did what it was told: its first sentence said that it writes OpenSCAD and that many people print what it makes, its rules asked for simple solids and walls that print, and Auto sent ordinary objects to the kernel of simple solids. Teams began with stand-ins that nothing said to replace. One sentence spoke of quality, and none of materials, construction, fasteners or the sizes that real products have.

So printing is now one of three answers to a question that every request has: what is this designed for?

| Design      | What it means                                                                                   | Kernel while it is on Auto                        |
| ----------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Realistic   | Like the real product, built as that is built, in its materials. The default                    | Replicad                                          |
| 3D printing | Prints at home without supports, fits and works as printed                                      | The assistant or the small model picks, as before |
| Sheet metal | Cut from flat sheet and bent, with a flat pattern, so that a workshop can make it from the file | Replicad                                          |

It is chosen in the settings for every project, in a project's own settings, and in the composer beside the kernel. In the composer it is always in sight, where the kernel is left out on Auto, because it decides more about the result. The choice is kept with the project. It does not change a model that exists: it counts from the next request on.

The rules for each design are in `designs` in `content/pack.json`, so they can get better without a new app. An app that is older ignores them. The assistant gets one set of rules and never all three, because rules that do not apply are what made the toys. What was about printing left the words that every request gets.

The person's words come first. Somebody who asks for a print in a project that is realistic gets a print, and one who picked OpenSCAD keeps it. `design.rs` in the core says which kernel a design leaves open, and two proofs hold that a design never picks a kernel it cannot be made in and never hides the guide its kernel needs.

That the models come out better was not measured with a model that answers, because that needs a sign-in to staging. What was measured is that the parts these rules ask for can be built.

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
