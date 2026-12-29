# Decisions: mechanisms

## D356: Each kind of joint has an example that a person would make, and it is measured against a formula

Seven examples are new, and the gearbox has become one: a box with a drawer (limits), a camera on a ball head (a ball joint), a chest that closes softly (damping and dry friction), an arm that lifts a cup (motors), a scissor lift (closed loops), a screw jack (screws) and a breakaway clip (joints that break). The robot arm stays as it is, because the room, the list of projects and the trial's own demo show it. The arm with the cup is a model of its own.

**The joints say what the shapes do.** The ball head's cone follows from the radius of its stem and the height of its rim, and the step of the jack's thread is that of the thread that is drawn. So a model that is changed in one place has to be changed in the other.

**What is drawn is not always what touches.** The lift's rollers touch only the plate and the rails, and do not rub, because a roller turns on its bearing. The arm feels the cup by eight rubber studs and the cup's round wall. With flat pads it held the cup in one point at a time, and the cup crept and tipped.

**What is held by friction alone needs steps half as long**, 0.25 ms. With the usual ones the cup crept 2 mm up through the fingers and leaned by 5°. Its file states the step, so other models stay as fast as they are.

**A joint that follows another is written with the one that goes further as the follower.** MuJoCo takes how firm such a tie can be from both joints without their ratio. A nut that lifts by 4 mm in a turn was then far too soft, and its load fell through the thread.

The decision model has not learned the new examples, so the assistant does not offer them by itself yet. Their training text is written.
