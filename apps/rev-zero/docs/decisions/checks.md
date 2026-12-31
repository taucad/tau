# Decisions: seeing what an analysis found

A check asks how a model does under load, heat or flow, and shows the answer on the model. The app's half is `App/Analysis/`, its drawing is in `App/Viewer/`, and its rules are `check.rs`, `check_look.rs`, `check_row.rs`, `legend.rs`, `limits.rs` and `fine.rs` in `core/src/protocol/`, with their proofs. `CheckSource.swift` asks the core's engine (`core/src/study/desk.rs`) and turns its answer into what is shown. Most views for CI show three results of the engine that was tried for the charter, and `analysis-real` asks the real one.

## D373: A check is asked for in the menu under the project's name, and a result belongs to one drawing

Nothing of it stands over the model until somebody asks. Few models are checked, and few of those often, so a button on the main screen would be in the way of everybody else. While a check is on, a row over the bar has its controls, and it goes with the result. Turning gravity on closes a result (D335). A check runs only when a person asks: it takes battery, and an answer nobody asked for is in the way.

What is asked stands in the project, as JSON in its folder `studies` (D365). Without one there is nothing to ask, so the menu has no such entry. It says what would be found out, such as "Check heat", because "Check it" told nobody what it does. With several questions it is "Checks", and opens a list of their names. On a Mac and an iPad with a keyboard "Check the model" is in the View menu too. `what_is_offered_can_be_done` proves that a check is offered only for a whole model at rest that has a question, and never while another one is on. While it runs, the row says what is being checked. Real things beside the model and parts that are only hinted at are left out. One engine serves an open project and keeps what it worked out until memory runs short, so the next answer costs less.

A result says something about each point of one drawing. When the model changes its colours go at once, and the menu says "Check heat again". `check.rs` proves that a result is never shown on another drawing, and that an answer which comes too late changes nothing. Stop works at every moment. Nothing is held in memory once the result is closed.

With a result on the model a finger reads the value under it. Without a finger the worst spot is marked, and when it is out of sight the mark says that it is behind.

## D374: Colours in counted steps, which nobody has to tell apart

The scale has 4 to 10 bands with round numbers between them, from light yellow to dark red. A thin dark line lies on the model wherever one band meets the next. So there are three ways to read it: by colour, by how dark it is, and by counting lines. `more_is_darker` proves that each band is darker than the one before by enough to see, so it also works in grey. A rainbow was left out, because its order has to be learned and it is not even in how dark it is.

The colours are the same in light and dark, are lit only a little and have no shine, or one value would look like two. When single spots are far above the rest, the scale ends below them and its last number has a plus.

A flat face has only its corners, and colours between two far corners would be wrong. So a check looks at a finer mesh, which the core makes from the one that is drawn. `the_pieces_are_the_triangle` proves that the finer triangles cover the old ones exactly and leave no gap to the next one.

## D375: Bending is drawn larger, and the screen says how much

Most parts bend by less than anybody can see. The app draws it 1, 2, 5, 10, 20, 50 and so on times as far: the most with which nothing moves by more than a tenth of the model's size. The scale says "Bending drawn 200×", and a tap there shows it as it is.

A cut shows the values inside, from three sides, and is moved with a slider. The model is not bent there, because the face of a cut would not bend with it. What flows round a model can only be seen in a cut, so one is there from the start. `check_look.rs` proves that it stays, that a cut never leaves the model, and that a model that is cut open is not drawn bent.

## D376: A limit is kept, broken, or too close to say

Each number of a result has its unit and how far off it can be. The verdict looks at every value within that reach. When all of them keep to the limit it is kept, when none does it is broken, and otherwise the app says "Too close to say". When nobody knows how far off a number is, that is also the answer. `limits.rs` proves the first two for every value within reach. Each verdict has words and a symbol.

The app never says that something is safe. Under the results it says that they are an estimate, and what was assumed is listed.

## D377: The result in pictures, in a row over the numbers

Results opens with a row of pictures: every field on the model first, then cuts, at most eight. `a_row_shows_every_result_it_has_room_for` proves that no field is left out while there is room. A tap opens the app's slideshow, where they can be swiped through, shared and drawn on for the next message.

Each picture can be read alone. It has what was asked, the scale with its unit, how many times larger bending is drawn, and the worst spot with its value. It is taken from the first corner from which that spot can be seen, and a cut goes through it. Pictures are always light, because they are shared and printed. They are drawn when somebody first opens the results, and are gone with the result. In the row stands only the model with the field's name under it, because the scale could not be read that small. A picture that fails is drawn again, and if that does not help, the app says so instead of leaving it out.

"Make a report" in the results writes the same down as a report of the project (`artifacts.md`), so that it can be kept, printed, or sent to a workshop as a PDF or a link. It begins with the limits, then has every number with how far off it can be, what no number says (such as that it breaks), all pictures, and what was assumed. When a picture cannot be drawn there is no report, because one without it would look whole. The core writes the words (`check_report`). `no_limit_is_kept_quiet` proves that a report says that all limits are kept only when each one is, and counts every one that is broken or too close to say.

A result has one report. A second tap opens it, and a new check writes a new one, so no report changes under somebody who has a link to it.

## D415: The assistant's step shows its pictures of a simulation while it works

The owner asked to see what the assistant sees when it checks strength, heat or flow, and to be able to follow it. A step had one picture, without words, and only once the tool had ended.

Now a tool hands over each picture as soon as it is taken (`TurnWork.see`), and the step that goes on shows it at once, in the same row and slideshow as everything else the assistant looks at (`pictures.md`, D255). Under it stands what it shows, such as "Stress, at most 11.5 MPa", and VoiceOver reads the whole sentence. The row has room for the model only, and the scale is in the slideshow. The first picture is the one that the assistant itself is shown. `a_person_sees_first_what_the_assistant_saw` proves that, whichever result it is of, and that no picture is there twice.

A step has at most four, because the assistant waits for them and often checks again after a correction. A project keeps the last 120 pictures that its agents saw. It was 40, which a few checks would have used up. A picture that cannot be drawn is missing from the step without a word: the numbers are what the assistant goes by.

# Decisions: checking a model fast

A check is worth most when it can be asked after every change. On a large model of 533 parts, each question used to make the whole model again and then join all of it. On the machine that measured it, a question about an unchanged model took 9 seconds, and a remark in one file 25. Now they take 0.02 and 0.2. The first look at that model still takes half a minute, and most of that is its own scripts. `examples/edits.rs` measures it for any folder.

## D600: Parts are compared, and joined only to judge how they are made

A check looks at each different shape once, in the space it was made in, as triangles in a tree of boxes. Then it compares only the bodies whose boxes are near each other. That says which bodies hold together and which are in the same place. Triangles stray a little from a round surface, so an answer is given only when it holds for the surfaces too, and otherwise those two get finer triangles. No model is too large for this. Where there was no room to look at two parts, the check says so.

What would go wrong when a model is printed or milled needs closed surfaces, so there the parts are joined, which can take ten times as long. `needs_joined_check` allows that for a model designed for one of these ways, after a change if it has up to 8 parts, and otherwise once, before the work ends. Whoever asks how much material it takes gets it too.

It runs on the cores of the processor. The work is many short and uneven walks through trees that end at the first contact, which a graphics processor does badly. The analyses of `core/analysis` are the other way round.

## D601: What was found stays when the triangles go

Sizes, volumes and what two parts are to each other take a few bytes. Triangles take megabytes, so they go first. An answer is kept under the names of both shapes and how one lies to the other, and a name says how a shape was made. So a part that moves is compared with its neighbours again and nothing else is. `specs/contact` proves that a kept answer is the fresh one, whatever was let go of meanwhile.

## D602: A step of a script goes when it is worth least

A script's steps were forgotten after three runs, and an assembly runs one script for each of its files. So one with four files forgot the first before it was asked again. Now a step stays as long as there is room. When there is not, the ones go that took the least time for what they hold, and what nobody asks for sinks (GreedyDual). The dearest keep a quarter of the room, also when what is on the screen fills the rest. What they take is counted and not asked of the system, which walked all of memory for each part.

## D603: The engines of the app share what they keep

An open project has an engine for its scene and one for questions, and each made the same shapes. What a shape is made of is in its name, so one memory serves them all. Each engine brings its own room. `engines_that_share_stay_within_their_rooms` proves that together they take no more.

## D604: The clock counts the step, and only what is broken is a fault

Beside what the assistant does now stood the time of the whole request, so a check of a minute seemed to take two hours. The clock now begins with the step. How long a request took is said when it is over.

A check that could not look at everything said that it found a fault. Now a fault is what is broken. A doubt is called one, and what was not looked at is said as that.
