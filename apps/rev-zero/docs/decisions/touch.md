# Decisions: a finger on the model

How a part is taken hold of, moved and let go, with physics on and off. The rule is `core/src/protocol/touch.rs`, and `core/src/protocol/hand.rs` keeps it in step with physics (`trial.rs`). Both are proved in `core/proofs`. The owner found that nothing said when a finger had something that would move, that the tap in the hand came only after dragging for a while, and that it was not plain which part moved. They asked for one design for all of it, seamless between moving a joint and pulling with physics.

**Built: the rule, its proofs, the new name (D620), the viewer, the room, a pointer and a pencil, VoiceOver, and a pull that somebody asks for in words.** [What the app does](#what-the-app-does) says how, and what may come later.

## D620: The switch is "Turn on physics"

It was "Turn on gravity". Gravity is one of the things it turns on: tendons pull, springs push, soft things bend, joints break, and in some models nothing falls at all. "Real physics" would promise more than is true, because a model may move slower than life (D334) and nothing in Rev0 calls a result real or safe. "Simulate" would be taken for "Check it", which simulates too. "Try it" was the first name, and did not say what it was for (D335).

While it is on, the line says "Physics is on. Pull a part with a finger.", and "Nothing moves by itself." where everything only stands there. The names in the code (`Act::Gravity`, `turnOnGravity`) stay until the work on physics that is under way has merged.

## D621: One rule for a finger, with the same beats everywhere

`touch_step` holds for a model at rest and for one with physics on, in the viewer and in the room, for a finger, a pencil and a pointer.

| Beat                       | What happens                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| A finger lands             | What can move answers in the same picture (`TouchMark::Answer`). Nothing is felt yet                  |
| It rests for `TOUCH_REST`  | The finger has the part: `Take`, and `Took` is felt, before anything has moved                        |
| It moves                   | The part follows. The app says after each move whether the part is at an end and whether it has moved |
| The part can go no further | `End` is felt, once                                                                                   |
| The finger leaves          | `Release`. A joint that is somewhere new is a new value, and `Set` is felt                            |
| The touch is taken away    | `Release`, and a joint goes back to where it was taken, because nothing was meant                     |

A rest is 150 ms. The system waits as long before it gives a touch in a list to the button under it, so every hand knows the beat. It was 200 ms for a joint, and a pull had no rest at all.

**One thing differs, and for a reason.** With physics on, a finger that moves off at once pulls too, after 6 points (`TOUCH_PULLS`) and not the system's 10, because a pull changes nothing until it is kept. Without physics the same move turns the view, also when it began on a part that a joint moves. There a hand changes the model itself and saves a version, and nobody is to change a model by looking at it. The other way round was weighed: a drag that bends a joint is found sooner, but turning a hand would bend its fingers. So the part glints as the finger passes (`Turn { passed: true }`), and until somebody has held a part once, the line over the bar says "Hold a part to move it".

A tap selects as ever, and only a touch that did nothing else is one (`Tap`). A second finger moves the view. It never takes a second part, and never takes the first one away. The model has no menu under a long hold.

## D622: The part itself answers, and what is in a hand is marked four ways

Colour alone says nothing to some eyes, and a finger covers what it is on. So `TouchMark::Held` is all of these:

- **Its own colour.** The whole part in teal with a bright rim, stronger than a part that is selected. A tendon is marked along all of its length. For a joint it is every part that the joint moves.
- **A ring where it was taken hold of.** It stays on the part and goes with it. It is filled when the part is at an end.
- **A line from the ring to the finger**, from 8 points on (`touch_line`). It is how far the part is from where the finger asks it to be: the stretch of a pull, or a joint that can go no further. It is dashed at an end. The renderer draws ring and line in the model's own picture, from the finger's newest place, so they answer at once also when physics runs slow.
- **Its name and its value beside the finger**: "Index flexor · 2.4 N" for a pull, "Lid · 32°" for a joint. Never under the finger, never off the screen, never under the top row.

The answer to a landing is the same colour, weaker, growing over the rest. It is whole at once where the first move already pulls, and under a pointer. When physics is turned on, everything loose answers once, so that it is plain what can be pulled before anything is touched. With Reduce Motion it stands still for a second.

## D623: Three feels, each for something the person did

| Feel   | When                                               | iPhone        | For the eye                         |
| ------ | -------------------------------------------------- | ------------- | ----------------------------------- |
| `Took` | The finger has the part                            | medium impact | The ring appears                    |
| `End`  | A joint reaches its end, or a pull its most        | rigid impact  | The ring is filled, the line dashed |
| `Set`  | A joint is let go somewhere else than it was taken | light impact  | The value stays beside the part     |

What the model does by itself is never felt: no fall, no bump, no frame. A feel that comes all the time says nothing. Each has a twin for the eye, because an iPad has no such motor and people turn it off.

`Host.feel` made a new generator for each feel, which has to wake the motor first. The generators are kept, and `Wait` at the landing is also the moment to wake them, so `Took` comes on time.

## D624: A finger is as wide as a finger

`touch_pick` takes what the middle of the finger is on and the nearest thing that can move. What can move and lies under the finger wins over what cannot and lies under its middle, within the finger's own radius as the screen gives it, between 12 and 22 points. A tendon three points wide is no longer missed by a hair. What can move and is under the middle always wins.

`touch_can_move` says what can move: with physics on what is loose, and without it what a joint with a slider moves, where the model may be changed.

## D625: A finger and physics never fall out of step

Physics can end, start over or be kept while a finger is down, with the other hand or by itself. The viewer kept its grip then, and the next move of the finger pulled again at a part that was chosen for the run before. `hand_step` takes every event of either kind. A finger that pulls loses its hold in the step in which its run ends, and a finger on a joint when physics is turned on. The solver is told `Took` and `LetGo` by a finger's own steps and by nothing else.

## D626: A pointer, a pencil, VoiceOver and the room

- A pointer or a pencil above something that can move is `Over`: the part answers, and the pointer is an open hand, closed while it holds.
- VoiceOver says what is taken, its value when the finger rests, and "as far as it goes". Whoever cannot drag asks for it: "pull the index flexor with 5 newtons" goes the way of a finger (DESIGN.md, "what a person can do by hand, they can ask for").
- In the room the rule is the same, and a finger on nothing that moves slides the model as ever.

## D627: How far a part can go is drawn through the point that was taken

A hand learns where a joint ends only by reaching the end. So the way of the joint is drawn (`touch_travel`), thin, in the model's own picture:

- **A joint that turns** has part of a circle about its axis, through the point that was taken, from one end to the other, with a short stop across it at each end. **A joint that slides** has a straight line along its axis. What turns all the way round has a whole circle and no stops.
- **The ring rides on it**, like the knob of a slider. A dot stays where the part was when it was taken, and the stretch between the dot and the ring is in the part's colour: it is what the hand has changed, and what letting go will save. At an end the stop grows heavy, with the ring that fills in and the one hard tap of D623.
- **When.** Faint as the finger lands, with the answer, so that it is plain how far the part can go before it moves. Whole while the part is in a hand. It fades with the other marks. A part that is selected shows it faintly too, so a tap is enough to look, and so does a part under a pointer. Nothing is drawn for a model at rest.
- **With physics** it is the way of the joint that the part hangs on, with the ends the model gives it. Something else may stop the part sooner, and then the line to the finger says so. A loose part, a soft one and a tendon have no way of their own: for them the line and the force beside the finger are the measure.
- A way that is shorter than 24 points on the screen is left out (`touch_way_shows`): a slide seen from its end, or a small part far off. The value beside the finger is there in any case.

Left out: copies of the part at both ends, which cover the model and cost a second drawing of it, and numbers on the way, since the value is beside the finger. A switch that shows every way of a model at once is not built. It would stand beside "Grid".

## D1330: A part that was tapped has its name beside the place

A tap coloured a part, and its name was only in the parts list. Now the name stands 12 points from the place that was tapped, with a dot on that place, and both stay on the part as the model turns, moves or is changed (`core/src/protocol/pick.rs`). It is the same in the viewer and in the room, and goes along from one to the other.

Where another part is called the same, the name has the place in the assembly too, as the parts list does: "Link · Forearm", because the upper arm has a link as well (`part_label`).

It makes way for whatever says the same or something else there: the open parts list, which marks the row, the name and the value beside a finger that has a part, and a result or a cut. It is not there while another part is in front of the place, because it would seem to be that one's, or while the place is out of the view. When these are over it comes back. It goes with the tap: a part that is selected in the list or by the assistant has no place that was tapped, and no name on the model.

It has a card's colour and not glass, like a measured value, because it stays on the model and is to be read at a glance.

## D1331: Another tap on a part lets go of it

A tap on the part that is selected lets go of it, and so does a tap beside the model, as before. Two taps in quick succession still show the whole model (`tap.rs`): the second takes back what the first did, be it selecting or letting go.

A tap lets go only of what can be seen to be selected, by its colour, its name or its row in the list. A part that is shown alone has no colour, and without this rule the first tap on it would seem to do nothing. One copy out of several that are selected is selected by itself first.

## What is proved

`core/proofs/src/touch.rs` and `hand.rs`, for every state and every event, by induction:

| Claim                                                                                                            | Proof                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A hold begins only with `Take` and `Took` in the same step, under a finger that is down                          | `a_hold_never_begins_unfelt`                                                                               |
| Takes and releases follow each other in turn                                                                     | `every_hold_ends_with_one_release`                                                                         |
| The part in a hand is the one the finger landed on, and it could move                                            | `the_part_in_a_hand_is_the_one_touched`                                                                    |
| A rest takes with physics on and off                                                                             | `a_rest_takes_in_either_way`                                                                               |
| Without physics no move of a finger takes anything                                                               | `a_sweep_never_changes_a_model`                                                                            |
| With physics a pull begins as the finger moves, and never turns the view first                                   | `a_pull_begins_as_the_finger_moves`                                                                        |
| What cannot move is never taken                                                                                  | `what_cannot_move_is_never_taken`                                                                          |
| A clock of an earlier landing changes nothing                                                                    | `a_late_clock_changes_nothing`                                                                             |
| Fingers that moved the view take nothing, and a second finger changes nothing that is held                       | `a_turn_never_becomes_a_hold`                                                                              |
| Once no finger is on the model, nothing is held or marked, and what was held was released once                   | `letting_go_always_lets_go`                                                                                |
| What took a part or turned the view is no tap                                                                    | `a_hold_is_never_a_tap`                                                                                    |
| An end is felt once, a new value only when there is one, and nothing while nothing changes                       | `an_end_is_felt_once`, `only_a_new_value_is_felt_as_set`, `nothing_is_felt_while_nothing_changes`          |
| What is in a hand is marked, what can be taken answers from the landing, and nothing else is marked              | `what_is_held_is_marked`                                                                                   |
| The solver pulls exactly while a finger holds, and a hold ends in the step in which its run ends                 | `hand_invariant_is_inductive`, `the_solver_pulls_while_a_finger_holds`, `a_hold_ends_with_what_it_held_in` |
| A landing cannot be wrong about whether physics is on, and nothing in a hand is kept                             | `a_landing_cannot_be_wrong_about_physics`, `nothing_in_a_hand_is_kept`                                     |
| A finger beside something thin is on it, within its width and no further                                         | `a_finger_is_as_wide_as_a_finger`                                                                          |
| A glow is whole at the moment in which the finger has the part, and one that comes by itself goes                | `a_glow_comes_and_goes`                                                                                    |
| A joint that was taken at its end is at an end only when the finger asks for more                                | `a_shut_lid_does_not_knock`                                                                                |
| The words beside a finger are never under it, off the view or under the top row                                  | `the_words_are_seen_beside_the_finger`                                                                     |
| "Hold a part to move it" is said only where a rest would have helped                                             | `the_rest_is_taught_where_it_would_have_helped`                                                            |
| A pull that is asked for in words is no harder than was said, and no harder than a finger may pull               | `nobody_asks_for_more_than_a_finger_may`                                                                   |
| A pull that trembles at its most is one end and not many                                                         | `a_pull_at_its_most_does_not_tremble`                                                                      |
| What is no number is no force, and a pull with no number in it is never at an end                                | `what_is_no_number_pulls_nothing`                                                                          |
| How far a part can go is drawn only for what a finger is on or what is selected, at full strength only in a hand | `how_far_is_shown_only_for_what_is_marked`                                                                 |
| The point that was taken is always on what is drawn, which is as long as the joint's way                         | `the_part_is_on_its_way`                                                                                   |
| A stop is shown reached exactly when the part can go no further, and what goes round has none                    | `a_stop_on_the_way_is_the_end_that_is_felt`                                                                |

For taps and names, in `core/proofs/src/pick.rs`, whatever the list, the tree or the assistant selected before:

| Claim                                                                                                        | Proof                              |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| A part that a tap has selected is let go of by the next tap on it, and one after that selects it again       | `another_tap_on_a_part_lets_it_go` |
| A tap on another part goes to that one at once, and a tap beside the model lets go of all                    | `a_tap_goes_to_what_it_met`        |
| Every tap on a part changes what is seen: the colour, the name or the row                                    | `every_tap_on_a_part_is_seen`      |
| The name is that of the part that was tapped and is selected, and never there while the parts list is open   | `the_name_is_of_what_was_tapped`   |
| The name makes way for the list, a hand, a result and a part in front of it, and for nothing else            | `a_name_is_alone_on_the_model`     |
| The name is whole in the view, under the top row and clear of its place, and gone when the place is not seen | `a_name_stands_beside_its_place`   |

The first run found two faults in the rule: a hold that ended with the last finger kept its part in mind at rest, and a pointer above the model was taken for a finger that had left. Breaking the rule on purpose, a sweep that takes without physics and physics that never takes a hold away, fails the proofs that name them.

Not proved, because only a hand can say: whether 150 ms and 6 points feel right, and how strong the marks have to be on pale parts and in the room. Each is one number.

## What the app does

The ring needs to know where the point that was taken is in each frame. On a rigid part that is the part's place times the point. On something soft and on a tendon it is the drawn corner nearest to where the finger landed, followed through the frame's shapes, because the solver holds a node of its coarse grid there and a tendon has no point of its own. A pull is at its most by `touch_at_most`, from the frame's force and the most of what is held, which `Run::hold` knows, each made a whole number of thousandths by `touch_force`. With physics on, a part is also at an end when its joint is ([D663](physics-words.md)).

1. **One hand for the viewer and the room** (`ModelHand`). `FingerRecognizer` hands it every landing, move and leaving. It finds what is under the finger, sends events through `TrialDesk` and `hand_step`, and does with the part what the step says. Whoever shows the model (`HandHolder`) says how it is seen, turns or slides it, and draws the marks. `HandWords` has the name and the value. The main button of a Mac goes the same way.
2. **The viewer** (`ModelCanvas`) draws ring, line and the way of the joint with `Hand.metal`. The core lays that way out in the picture (`grasp_way`), from the joint's handle, or with physics from where the solver has the joint now. What the finger does not take turns the view.
3. **The room** (`Room`) draws the same ring and line into the same picture as the model, so that they stay on the part between two pictures of the camera. Its shader has the same colour and rim, and a little light of its own for a dark room. What the finger does not take slides the model. A pull goes on while the finger rests and the phone moves. A joint waits for the finger, or a hand that trembles with the phone would change the model.
4. **A pointer and a pencil.** What is under them is looked for 30 times a second at most. On a Mac the pointer is an open hand over what can be taken and a closed one while it holds. An iPad's own pointer has no such shapes, and there the part answers.
5. **VoiceOver** says "Holding", the name, the value once the finger rests, and "As far as it goes".
6. **Asked for in words**, with `pull` in the assistant's tool `show`: "pull the index flexor with 5 newtons". It turns physics on, pulls evenly for 2 s in sight of the person with the same marks, lets go, and says which parts went how far (`trial_host/asked.rs`). Nothing is felt, because no finger is on it. A finger of the person's goes first. No part is pulled harder than a finger may, and the answer says so. `try_model` stays the one for the assistant's own questions.
7. Later: a second finger that turns the view while the first holds. A joint that clicks back to where it was taken. A feel when a joint breaks (D336). A word for why something does not move.

## D1460: What a hand does to a joint is drawn in the next picture, and never waits for a build

The owner moved doors and lids of an assembly of 1,900 parts, and they came seconds after the finger, went on moving when it had left, and lost their mark on the way. The value beside the finger was right all the time. Only the picture was late.

**What was wrong.** A joint takes parts that are there to another place, and yet each step of a finger was a change of the scene that had to be built before it was seen. The steps went to the scene one behind the other, and none was ever left out. On the owner's model a build took about 175 ms on a fast computer, so a finger that made 60 steps a second left the picture further behind with each. Most of each build went into two things that had nothing to do with the joint: which meshes a drawing still holds was looked up for every mesh in all others, and the parts list worked out the axes of each part for every pair.

**What holds now**, for every kind of joint (turns, slides, balls, what is held fast, followers, chains, circles), for the tendons, springs, muscles and jumpers that go from part to part, and for the joints of things beside the model, in the viewer and in the room, for a finger on a part and for a slider:

- **The picture is the newest value over whatever was built last.** A model brings what its joints do along with it (`core/src/posing.rs`), and each picture asks that where the parts are. It is the same solver that a build uses. A build that arrives has the same parts in the same places, so nothing moves, fades or loses its mark.
- **No value waits behind another** (`steer_step`). The scene has one value to answer at a time, and then gets the newest. It gets none before the hand lifts, except where there is a circuit: what is said of one goes by how long its jumpers are, and follows a build behind while all that is drawn does not wait.
- **A cord is the same skin round another line.** A model brings the path of each tendon and jumper with the bodies that carry it. The skin has as many points however the cord runs, so only these go to the graphics, as in a trial (D355).
- **The finger has the joint where it is, and the number is round.** The part follows the finger itself. When it lifts, the joint goes the last half step to the number that is written down in a quarter of a second.
- **A number that is typed glides**, as every other change does (D104).
- **A build of such a change is about seven times as fast** (175 ms to 25 ms on that model), which everything else that changes an assembly gains too.

| Claim                                                                                      | Proof in `core/proofs/src/steer.rs`             |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| With the old rule values pile up behind a finger                                           | `a_row_of_values_is_what_went_wrong`            |
| What the slider says, what was given and what was sent agree at every moment, by induction | `all_that_is_said_holds_at_every_moment`        |
| The picture has the newest value whatever was built                                        | `the_picture_never_waits`                       |
| The scene is asked for one value at a time while a hand is down                            | `no_value_waits_behind_another`                 |
| The last value is sent, before the hand's lifting                                          | `the_last_value_is_never_lost`                  |
| A hand that rests is caught up with                                                        | `a_hand_that_rests_is_caught_up_with`           |
| The picture goes by the scene alone only once that has every value                         | `the_scene_alone_is_drawn_only_when_it_has_all` |
| A joint comes to rest without a jump                                                       | `a_joint_comes_to_rest`                         |

The proofs are about the rule and hold for any number of steps. They assume that the scene answers what it is asked in order (`specs/scene`). That the parts are where a build has them is arithmetic in floating point and is not proved: `core/examples/posing.rs` works every joint of every example in CI and compares each part with a full build, to a hundredth of a millimetre, and each cord with the surface that is built, to a twenty-fifth of its half thickness: a build may begin to count the sixteen sides of a cord elsewhere round it. It does the same for a second one of the model beside the first. That the app draws what the rule says is a claim about Swift, and the views `arm-hand` and `cords-hand` measure it: the part is under the finger, with the muscles on it, and no build came in between.

A finger still cannot take hold of a joint of a thing that was put beside the model. Its slider works it, and what that moves is seen at once.
