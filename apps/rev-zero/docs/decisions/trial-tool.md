# Decisions: the assistant tries its own models

`try_model` asks physics a question about the open model and answers in words and numbers. When a question goes on, when it is over and what may be said of it is in `core/src/protocol/attempt.rs`, with its proofs. `core/src/trial_host/attempt.rs` asks the solver, and `App/Agent/TrialTool.swift` is the tool. Try it on Linux with `cargo run --release --features physics --example attempt`.

## D353: The assistant's trial runs beside the person's, and changes nothing

A trial in the app belongs to the person: they turn it on, pull at things and decide what is kept (D333). The assistant asks a question of its own. So its trial runs by itself on a thread of its own, faster than life and without a picture on the screen, and nobody's trial is started or stopped by it. Nothing in the model changes. An agent that works in an idea of its own tries that idea, whatever the person looks at (D260). A thing that the model is made for, such as the phone for a stand, is in the trial only, and is no part of the scene afterwards.

There is one tool with a `kind`, not one for each question, because every tool costs the assistant attention in all conversations. The kinds go from what is asked most to what is asked least:

- `stand`: everything is let go. Does it stay where it was put?
- `tilt`: then the ground leans further and further. At what angle does something go?
- `pull`: then a part is pulled or pushed harder and harder. At what force does it go?
- `drive`: the program of a circuit runs, and one of its values goes to a number (D968). Does what the servos hold get there, and how fast?

`tilt` and `pull` begin with `stand`, so a model that falls over by itself never gets a good number.

**The words of the family.** What the assistant checks with other physics, such as strength or heat, is a second tool, `check_model` (D378). The two have to read as one, so that the assistant learns how to ask once:

| Word        | In both tools                                                                           |
| ----------- | --------------------------------------------------------------------------------------- |
| `kind`      | The question, as one plain word. A new question is a new word here, and no new tool     |
| `part`      | The part it is about, by the name that people see. Left out when there is only one      |
| `towards`   | A side, from `left`, `right`, `front`, `behind`, `up` and `down`, as in `place_beside`  |
| `most`      | How far to go, in the unit that the kind names: degrees, newtons                        |
| `to`        | For `drive`: the number that a value of the program goes to, in so many `seconds`       |
| `with`      | Real things that are there for the question only                                        |
| `expecting` | What comes of it if the model is right, with numbers. It is said back beside the answer |

The answer has the same order in both, one line for each: first what came of it, beginning with capitals (IT STAYS, IT GOES, NOT KNOWN); then what was measured; then ASSUMED, with what nobody had said; then NOT CHECKED, with what the answer does not cover; and last that it is an estimate. A refusal names what there is to choose from. A picture of the end comes with it where there is something to see, with the parts that bent as they are bent then.

## D354: "It stays" is never said for want of time

A wrong "it holds" is the one mistake that people pay for. So it is only said when all of the question was seen and nothing went. When time runs out, 20 seconds of the solver's work at most, or the solver loses its way, the answer is that it is not known, with how far it came. What was seen to go is told all the same. The proofs hold this for every order of events, and that each question comes to an end.

What counts as going has two measures. A thing that is put on its stand by reckoning comes down a little before it rests, so when it is let go it may move 10 mm or turn 10°. The answer says how far each thing went, so nobody has to take the word "stays" for it. Under a load, 5 mm or 5° from where it came to rest is gone.

The angle or the force at which something goes is that of its last moment of rest, not of the moment in which it had gone far enough to be sure. A phone that slips half a millimetre at the start and then holds was first reported to go at 8°, and does so at 22°. What creeps before it slips is not at rest any more, so the number errs to the safe side, by about 2° in a lean to 45°. The load grows slowly for that: 15 seconds for a lean, 10 for a pull.

Two things are said with each answer as long as they are so. What nobody said a material for slides and weighs like printed PLA. And a hollow part that could not be cut into pieces (D331) is touched as if a skin were drawn tight round it.

## D355: In the room it is the same trial, and the table is its floor

"Turn on physics" is also there in the room, once the model stands. It is the trial of the viewer (D333 to D335) with the same buttons, and only one of the two shows it: the room takes it over when the viewer behind it is no longer drawn, and going in or out ends it. `App/AR/RoomTrial.swift` holds what is the room's own.

The floor of a trial is level and lies under the model's foot. In the room the foot stands on the table that ARKit found, so things fall onto that table, at life size. When the person has made the model larger or smaller, the trial is still that of the real size, seen larger or smaller, and the force beside the finger is the real one. The trial knows nothing else of the room: a thing that rolls over the edge of the table rolls on in the air, and it passes through a cup that stands there. Both would need the room's shape, which only phones with a depth sensor measure well enough.

A finger on a part that can move pulls it, and anywhere else it slides the whole model over the table as ever. The point it holds stays as far from the phone as it was. It is worked out anew for each picture, because in the room the phone moves too: whoever takes hold and steps to the side carries the part along.

Parts that the trial can move are drawn by themselves for as long as it runs, and the others stay in their groups (`RoomGroups`). Shade and shadow are worked out again about seven times a second while things move, as fast as the graphics processor gets done with it, and once more when all is at rest.

A part that is bent, such as a tendon, has a mesh of its own there for as long as the trial runs (`RoomTrial.Skin`). Its points are written anew in each picture, and after Stop it glides back like the rest (`RoomGlide`). `--demo room-tried-tendons` tries the elbow on the table.

The simulator has a table of its own but no camera: `--demo room-tried` lets a phone fall onto its stand on it, and `room-tried-pulled` lifts it off with a finger. How it looks on a real table only a phone can show.

## D664: The assistant is told how to write what moves by itself, and what it is told is tried

`write_assembly` taught hinges and slides only, so nobody who asked for a spring, a motor, a cord or something soft got one that works. The guide of `try_model` in `content/pack.json` now has those words, with one example and the units, which are the usual mistake. It goes with that tool, so an agent that cannot try a model does not read it.

A guide with a mistake in it makes the same mistake in many models. So the check of the physics examples takes the example out of the guide as it is, puts it between the parts that it speaks of (`core/examples/physics/guide`) and holds what the lever does against the sum by hand that the guide asks for (G1). The first run found that the guide named silicone as a soft material, though nobody knows how stiff it is.
