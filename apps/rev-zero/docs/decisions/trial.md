# Decisions: trying a model

A trial is the model with gravity on: things fall, rest on each other and can be pulled. Its rules are in `core/src/protocol/trial.rs`, with their proofs, and the app's half is `App/Trial/`. The solver is not in the app yet. Until it is, `TrialDesk.makeSource` is empty and nobody is offered a trial.

## D333: A trial belongs to one drawing, and the scene knows nothing of it until it is kept

A trial says where each part of a drawing is, by its place in the list of parts. For another drawing the same numbers would send every part somewhere else. So when the scene has a new drawing, the trial starts again from that one, and `two_drawings_never_mix` proves that no frame of the old one is shown on it. Each start has a number, and an answer that belongs to an earlier start changes nothing.

Stop works at every moment, also while the model is still being read. The parts then glide back to where they belong. With Reduce Motion they are simply there.

Keep asks the scene for one change, so one Undo takes it back. It is refused when the things in the scene, or the values of the first one, are no longer what the trial began with. What moved inside a thing, and shapes that were bent, cannot be kept, because the scene has no place to write them down.

## D334: The model may move slower than life, and never faster

The solver makes frames of a sixtieth of a second, one after the other, and leaves none out. At most three wait to be shown: enough to hide a slow moment, and few enough that the model answers a finger at once. When the solver cannot keep up the model moves slower, and after a quarter of a second lost the app says "Slowed down". The model is never hurried to catch up, because a clip that snaps in at double speed says nothing about the real one.

When everything lies still the solver waits and nothing is drawn, until a finger takes hold.

## D335: "Try it" has a row of its own over the bar

The three buttons in the bar already take almost half of a narrow phone, and a fourth would leave the field too little. So it stands over the bar, where "Show whole model" stands, and gives way to that one. During a trial Again, Stop and Keep are there. On a phone on its side the row goes while the keyboard is up.

One finger on a part that can move pulls it, and anywhere else it turns the model as ever. The point that was taken hold of follows the finger across the view and stays as far from the eye as it was. The force is written above the finger. The sliders of joints wait during a trial, because the solver has the joints then.

## D336: A joint that breaks is let go by our rule

USD can say at what force a joint breaks, and MuJoCo has no such joint. The rule compares the force in the joint with what it bears and has the solver let go. It stays broken until the trial starts again. The solver can let go only of what it was given as a constraint between two bodies, so the reader of USD has to write such joints that way.
