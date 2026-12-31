# Decisions: trying a model

A trial is the model with gravity on: things fall, rest on each other and can be pulled. Its rules are in `core/src/protocol/trial.rs`, with their proofs, and the app's half is `App/Trial/`. `core/src/trial_host.rs` reads the drawing's files as physics, stands all things of the scene up in one world under one floor, and runs the solver (D324).

## D333: A trial belongs to one drawing, and the scene knows nothing of it until it is kept

A trial says where each part of a drawing is, by its place in the list of parts. For another drawing the same numbers would send every part somewhere else. So when the scene has a new drawing, the trial starts again from that one, and `two_drawings_never_mix` proves that no frame of the old one is shown on it. Each start has a number, and an answer that belongs to an earlier start changes nothing.

Put back works at every moment, also while the model is still being read. The parts then glide back to where they belong. With Reduce Motion they are simply there.

Keep asks the scene for one change, so one Undo takes it back. It is refused when the things in the scene, or the values of the first one, are no longer what the trial began with. What moved inside a thing, and shapes that were bent, cannot be kept, because the scene has no place to write them down.

What Keep writes is the place of each thing and the position of each joint that has a slider. The heaviest part that no joint moves says where a thing stands. When other parts of it went elsewhere, or a joint of it broke, the app says so after keeping the rest. A trial is refused when the parts on the screen are not the ones that the files give, in the same places: then it would pull at something nobody sees.

## D334: The model may move slower than life, and never faster

The solver makes frames of a sixtieth of a second, one after the other, and leaves none out. At most three wait to be shown: enough to hide a slow moment, and few enough that the model answers a finger at once. When the solver cannot keep up the model moves slower, and after a quarter of a second lost the app says "Slowed down". The model is never hurried to catch up, because a clip that snaps in at double speed says nothing about the real one.

When everything lies still the solver waits and nothing is drawn, until a finger takes hold. Still means that for three quarters of a second nothing went further than a quarter of a millimetre. Things at rest creep a little in any solver, so asking for no speed at all would have some of them run for ever.

A tendon is drawn again in every frame, along the bodies as they are then (D344). Its triangles stay: `Supple` in `core/src/mesh.rs` gives new places and normals to the vertices that the graphics card already has indices for. `cargo run --release --features physics --example trial` holds what it drew last against what the files draw with the joints as they were kept. For the hand and the elbow no point is further off than 0.11 mm.

Something soft is a coarse grid to the solver and a fine surface in the drawing. `core/src/trial_host/bends.rs` ties each point of the surface to the piece of the grid that it is in or next to, and from then on it goes along. A kernel draws a straight cable with triangles as long as the cable, which could not bend, so a trial cuts the surface finer than the grid first. A finger holds the point of the grid that is nearest to it.

Hollow things are hollow to the solver: `world::fit` cuts them into convex pieces (D331) when the trial begins, and the pieces are kept for the next one. That takes up to a few seconds the first time, and "Put back" ends it. As filled things they threw out what stood in them, and the phone of our own example flew off its stand. What stands inside something else is pushed out, sometimes at the speed of a rocket. A trial ends with a sentence when a part is a kilometre away.

## D335: "Turn on gravity" is in the menu under the name, and has a row only while it is on

It is "Turn on physics" since D620, and a finger takes hold by the rule of D621 ([a finger on the model](touch.md)).

It was called "Try it" and stood over the bar with every model. The owner met it on a car that is one solid thing, could not tell what it was for, and then ruled that it is not to stand on the main screen all the time. So:

- **It is in the menu under the project's name**, in the room's own menu too, and in the View menu of a Mac and an iPad (`Act::Gravity`). It is there for every model, and grey with a reason while it cannot be used.
- **The name says what happens.** Again and Stop became Start over and Put back.
- **A line over the buttons says what is going on**, until somebody has pulled at something: "Gravity is on. Pull a part with a finger.", and "Nothing falls. Pull a part with a finger." when everything only stands there. `trial_hint` decides which, and `a_trial_says_what_it_is` proves that a trial is never on without a word before the first pull.
- **While it is on, its three buttons stand over the bar**, where "Show whole model" stands, and give way to that one. On a phone on its side the row goes while the keyboard is up. Afterwards nothing is left of it.

A result of a check is closed when gravity is turned on, because its colours belong to the model at rest.

One finger on a part that can move pulls it, and anywhere else it turns the model as ever. The point that was taken hold of follows the finger across the view and stays as far from the eye as it was. It pulls like a spring, with 20 N at most, or three times the weight of what hangs together where that is more. The force is written above the finger. The sliders of joints wait during a trial, because the solver has the joints then.

A soft part is held at one point of the solver's grid, which weighs so little that a spring has to be weak there or the point shakes. So what is left to go adds up while the finger waits, until the part follows, with 5 N at most or three times the part's weight. When the point is faster than 0.3 m/s or past the finger, that sum shrinks at once, or a sponge of a few grams would be thrown.

## D336: A joint that breaks is let go by our rule

USD can say at what force a joint breaks, and MuJoCo has no such joint. The rule compares the force in the joint with what it bears and has the solver let go. It stays broken until the trial starts again. The solver can let go only of what it was given as a constraint between two bodies, so the reader of USD has to write such joints that way.
