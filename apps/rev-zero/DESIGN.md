# Rev0 design guide

How Rev0 should look, behave and speak. Read it before you add or change a screen, a control or a sentence.

It applies the approach of Anthropic's Claude apps, the iPhone app above all, to an app whose subject is a 3D model. We take the thinking and not the clothes: Rev0 is not Claude, and does not use its name, marks, typefaces, colours or drawings as its own. Our look is black, white and paper with the R0 mark and the Rev0 wordmark.

[AGENTS.md](AGENTS.md) has the working rules and [the charter](docs/charter.md) the decisions. Exact values are in `App/DesignSystem/Theme.swift`. Where this guide and a charter decision disagree, the decision wins and this guide is corrected.

## Where this comes from

Anthropic has not published a design guide for the Claude apps that we could find. Each principle below says what it rests on:

- **Published**: Anthropic says it, about Claude or about building agents. The numbers point to [Sources](#sources).
- **Seen**: visible in the Claude iPhone app in December 2026.
- **Inferred**: our reading of the two. It may not be Anthropic's reason.

Every "In Rev0" is our own rule.

## Principles

### 1. The work is the screen

Claude keeps its surface plain so that what you are thinking about fills it. Anthropic compares it to a notebook or a clean chalkboard. _Published [1]. Inferred: this is why the chrome is nearly colourless._

In Rev0 the work is the model.

- The model has the whole screen. Controls float at the edges and panels leave it in sight.
- The model is the only strong colour. Everything around it is black, white or grey. The scale beside a result has the colours of the model it explains (D374).
- Nothing on screen promotes, congratulates or asks for a rating.

### 2. Quiet until touched

The composer shows its tools when you are writing. One plus button holds everything you can add, and the model's name is a small pill. _Seen: the open composer and its plus menu. Inferred: things appear when they become useful._

In Rev0:

- At rest, show the one next step. Show its options after the first tap.
- An option that few requests need belongs one tap deeper.
- Hide a control that can never apply here. Disable one that will apply soon, such as Undo. If the reason is not obvious, say it beside the control.
- When a control appears, it grows out of the thing that was tapped, and the thing stays where it was.

### 3. One place to ask

Typing, speaking, pictures, files and the choice of model all live in one card, and speech and text belong to one conversation. _Seen; published [2]._

In Rev0:

- `AgentBar` is that card, the same on every screen and in the room. Never show two: a sheet over a screen that has one goes without. The keyboard follows a finger that pulls a list down (`.scrollDismissesKeyboard(.interactively)`), and goes when the card is pulled down or the model is touched.
- Photos open in a drawer under the words (`PhotoDrawer`), which can be pulled up to the top row. It holds the system's picker and slides in. Never fade or dim that picker: on a phone it takes no touch while its opacity is less than full, and a simulator does not show it.
- What a person can do by hand, they can ask for, and the other way round. Both take the same path, so one Undo covers both.
- Dictation and conversation are two things with two symbols. A microphone turns speech into words you can read before they go. A waveform starts a spoken conversation.

### 4. Say what is happening, at the right depth

Too little detail and a person cannot tell whether the assistant is on track; too much buries them. Anthropic calls this a balance it is still working on. _Published [3]._

In Rev0:

- While the assistant works, one line says what it is doing now, in the person's words: "Rounding the edges".
- Where sessions share the work, the project's conversation shows only the wheel and the time (D247).
- That line is one state with one wording (`Activity`). It is the last line of the conversation, with the time the work has taken, and stands under the project's name in the list and on the page of projects. Work that ended while the person was elsewhere leaves one quiet line there, until they have been back: "The answer is ready" or "Waits for you". The bar says it wherever the conversation's line is not in sight.
- A time stands only beside the work as a whole. A single step never shows how long it took: that is noise.
- Show the model as soon as there is one, and let it change in place. A half-finished shape says more than a spinner.
- Never show code, tool names or raw errors.
- Afterwards, one or two sentences: what changed, and one thing worth knowing. The rest is a tap away.

### 5. The person is in charge

People can stop Claude and redirect it at any moment, and it takes special care before anything destructive. When it does not stop to ask, it should make its choices clear and reversible. _Published [3, 4]._

In Rev0:

- Stop is always in the place where Send was, and beside it once there is something to send. It works at once and keeps what is already good.
- Nobody has to wait to say more. A message sent while the assistant works goes in at its next step and does not interrupt it (D201). Send now, under a long hold on it, does (D215).
- Do the sensible thing and make it easy to undo. Ask first only when the readings lead to clearly different objects, or when a step cannot be undone.
- Confirm only what cannot be undone, and say what will be lost.
- Keep the person's own values and everything they did not mention.
- Leaving, going back or closing never loses work or words already typed.

### 6. A good default, and a visible choice

The model in use is named in the composer and changes in one tap. _Seen. Inferred: most people should never need to choose, and nobody should have to wonder._

In Rev0:

- Auto is a real choice, and the default wherever the app can choose well. When it has chosen, say what it chose.
- Describe an option by what it is good for, not by its specification.
- If a choice cannot be used, keep it in the list, say why and say when it returns.
- When a chosen thing fails, say so and offer the usual one. Never swap it silently.

### 7. Honest and calm

Claude is asked to be honest about what it did and did not do and how sure it is, and to leave out needless caveats and lecturing. It should be engaging only as a trusted person is, and a short exchange can be the best one. _Published [1, 4]._

In Rev0:

- Say what was measured as fact and what was guessed as a guess: "I made the hole 5 mm, for an M5 screw".
- If part of a request was not done, say so first.
- No streaks, badges, urgency, or notices whose purpose is to bring someone back.
- When someone has what they came for, let them leave.

### 8. Warm through words and care, not decoration

Anthropic's identity was designed for warmth, and its component library puts function first without losing character. _Published [5], by the studio that made it._

Rev0 has no warm palette, so its warmth comes from other places: plain words, paper instead of blank white, soft corners, controls that answer the finger, and a model that looks good enough to want. One thing on a screen may be memorable. In Rev0 that is the model, or the name while there is no model.

## The look

| Part        | Rule                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Colour      | Black, white and grey through `Theme`. Orange is for a problem only. Teal, Tau's own colour, marks the selected part in the viewer, lies behind the person's words in a conversation and marks words that open something: the name of a session, and a link. It is used nowhere else. State is never shown by colour alone.          |
| Emphasis    | One filled black control in a group: the main action, or whatever is on. In dark it is white. If two things are filled, one of them is wrong.                                                                                                                                                                                        |
| Type        | The system typeface in the system's text styles, so it grows with the person's setting. Nobody picks one: [the graph](#choosing-a-text-style) does. Sentence case everywhere. Numbers that change are monospaced digits.                                                                                                             |
| Surfaces    | Three layers: the canvas, paper cards for reading and writing, glass for small controls that float. Never put glass behind text to be read, or a card inside a card.                                                                                                                                                                 |
| Edges       | Lines and fills are parts of the ink, on the scale of the greys: 3 of 100 for the ground beside the main one, 6 behind a small button or the open row, 12 for the edge of a card, 44 for a line that says something itself. A hairline and a faint shadow lift a card. Not a heavy shadow, a gradient or a coloured border.          |
| Corners     | Buttons are circles, short labels are capsules. The rest goes by what it is: 40 for what reaches the edges of the screen, 26 for a card, 22 for what can be as low as one row, 12 for a picture among words. Inside another shape a corner is the outer one less the distance between them, so the two run side by side.             |
| Space       | `Theme.pad` at the edge of the screen and `Theme.gap` between neighbours. Nothing touches a divider, the status bar or another control. When a screen looks crowded, remove something before you shrink it.                                                                                                                          |
| Symbols     | SF Symbols in medium, and semibold when smaller than any words. One beside words is a step smaller than they are. One alone fills two fifths of its button or tile, at most 34 points, and four ninths of a button that is seen smaller than 44. It needs to be one that people already know, and always has an accessibility label. |
| Line length | Words stop at `Theme.barWidth` on an iPad.                                                                                                                                                                                                                                                                                           |

### Choosing a text style

Three questions lead to one size, weight and colour. `text_style` in `core/src/protocol/style.rs` is this graph, and a view gives the answers with `.surface` and `.styled`.

```mermaid
flowchart TD
  S{"1. Where does it stand?"}
  S -->|"Bar: shares a row with buttons, so a small name shows more letters"| B["words are 15"]
  S -->|"Talk: read in sentences"| T["words are 16"]
  S -->|"Rows: looked through, many at once"| R["words are 15"]
  S -->|"Page: the system draws the rows around it"| P["words are 17"]
  B & T & R & P --> Q{"2. What is it for?"}
  Q -->|"the one number of a page"| F["28, semibold"]
  Q -->|"title: where you are"| TI["semibold: 15 in a bar, 16 in talk, 17 over rows, 22 on a page"]
  Q -->|"heading: names a group"| H["as the words, semibold"]
  Q -->|"name: one thing among several"| N["as the words, medium (regular on a page)"]
  Q -->|"words"| W["as the words, regular"]
  Q -->|"action: what a tap does"| A["medium: as the words in a bar and on a page, else 13"]
  Q -->|"choice: what is chosen now"| C["13, regular"]
  Q -->|"detail, count"| D["13, regular, quiet"]
  Q -->|"hint: what to write"| I["as the words, quiet"]
  F & TI & H & N & W & A & C & D & I --> G{"3. How does it stand now?"}
  G -->|"usual"| K["ink, or quiet where it says so"]
  G -->|"back: done, not begun, for somebody else"| KQ["quiet"]
  G -->|"problem"| KP["orange"]
  G -->|"filled button"| KO["the colour on ink"]
```

The reasons are rules that hold everywhere, and each is proved for every surface, role, state and size of text a person can set (`core/proofs/src/style.rs`):

| Rule                                                       | Why                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| What matters less is never larger, heavier or darker       | The eye finds the order of a screen before it reads a word                                       |
| Two sizes on one surface are the same or 2 points apart    | One point of difference looks like a mistake                                                     |
| At most three sizes on a surface, besides one large number | Balance comes from few steps, used again                                                         |
| Nothing is louder than the title but that number           | There is one place to start                                                                      |
| A change of state changes the colour and nothing else      | Letters keep their width, so no line breaks elsewhere when a task begins or ends                 |
| A detail differs from its words in size and in colour      | At the smallest setting the system draws both sizes alike, and the colour still tells them apart |
| Words are never as small as a mark, and never faint        | 11 points and the faint tone are for arrows, which repeat what the row says                      |

On a Mac the graph and its sizes are the same. The system's own text styles are a third smaller there and do not grow with a setting, so the app draws the sizes of the core's table, and the lists and forms of the system take theirs from it too (`systemWords` on a row, `footnote` under a group). The text also follows the window: a step smaller where that is narrower than 1000 points, and a step larger from 1800 (`setting_in_window`, proved with the rest).

Four tones are enough. Whether they can be read on the canvas, a card and both bubbles, on light and dark, is checked when the core is compiled, so a colour that fails does not build:

| Tone    | What                                                           | Contrast at least | With Increase Contrast |
| ------- | -------------------------------------------------------------- | ----------------- | ---------------------- |
| Ink     | Black, white on dark                                           |                   |                        |
| Quiet   | 62 of 100 parts of ink, so it takes on the bubble              | 4.5               | 7                      |
| Faint   | 44 parts, for marks                                            | 3                 | 4.5                    |
| Problem | Dark orange, bright on dark; a dot or symbol is livelier, at 3 | 4.5               | 7                      |

The system's own secondary grey is not used: measured on a phone it had 2.9 to 3.7 to 1, where the Claude app has 6.

### Motion

- Motion answers a touch and shows where something came from or went. Use `Theme.quick`.
- Nothing moves on its own except signs of real work, such as the voice bars, the progress line, the words of an answer that is being written and the model changing, and the models in the project list and the parts of an assembly in their panel, which turn slowly so that every side can be seen. They rest after a minute, and stand still with Reduce Motion and in Low Power Mode.
- On the pages of projects and examples every model stands still. The one that was touched last turns, also after the finger has gone, until another is touched or the page is left or covered. One that a pointer is on turns meanwhile. With Reduce Motion it does not turn.
- A value under a finger follows it with no animation at all. A whole screen under a finger keeps the finger's speed when it is let go, comes to rest with `Theme.slide`, and can be caught again on its way.
- A model glides from one build to the next and never jumps. What has no counterpart fades.
- With Reduce Motion, things fade instead of travelling.
- A light tap in the hand marks listening and finishing, not every button.

## Patterns

### The composer

The [open composer](#2-quiet-until-touched) in the Claude app measures as follows on a phone 393 points wide. These are sizes to feel at home with, not a drawing to trace.

| Part                | Measured                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Card                | 8 points from the sides of the screen and from the keyboard                                                                                   |
| Row below the words | Discs of 36 points, about 9 apart and about 9 from the card's edge                                                                            |
| Words to the row    | 23 points from the foot of the letters to the discs                                                                                           |
| Model's name        | 13 points, two sizes smaller than the words                                                                                                   |
| Order               | Plus, model, then a gap, then conversation, dictation and send                                                                                |
| Colour              | Pale grey behind each control, near-black behind send alone                                                                                   |
| Pictures            | 80 points, 4 apart, 8 from the card's edge, each with its own remove button, whose target is 32 so that a tap on the middle shows the picture |
| Plus menu           | Rows about 52 points high, a symbol and one word, opening over the card                                                                       |

In Rev0:

- **There is one composer** (D251), `AgentBar`, for the projects page, a project, its panels, the room and a thread. A screen gives it a hint and, for a thread, a recipient. Nothing else to write to the assistant in is drawn anywhere, and what is added to its controls is there everywhere.
- **The hint says what to write there**: "What do you want to make?" on the projects page, "Describe it" in an empty project, "Ask for a change" over a model, "Reply in" with its name in a thread.
- **At rest** it is one row, 52 points high (`ROW`): the screen's own buttons, as high as the box beside them, then the box with its hint and the microphone. In a wide window, such as an iPad's, the box also has the plus menu before the hint and, where they fit, the names of the assistant's model and of the design (D582). On a phone they come with the keyboard. What stands in that place instead, such as a search, is as high.
- What the model is designed for (D257) is chosen in the plus menu, which says the present choice under "Design for". On the projects page, where a new design begins, it also stands beside the assistant's model; in a project and its threads it does not (D576). The kernel follows it, unless it is on Auto.
- The names stand in a row that scrolls, so a long name or one more choice never pushes the microphone and Send away.
- **Tapped**, it opens to the full width with the words on top and one row of controls below. A tap anywhere outside it closes it to the same row (D583), which keeps an unsent draft; what was tapped gets that tap as well. Pictures that wait to be sent keep it open, without the keyboard.
- A 36-point disc still has a 44-point target.
- Send appears filled only when there is something to send.
- Listening, working and writing use the same card in the same place.
- While the assistant works the row says what it does, and a tap on it opens the card as ever. What was sent and has not gone in yet stands pale at the end of the conversation, where it can be taken back.

### Panels

- The button that opens a panel closes it, and shows that it is on. All of them stay while the assistant works or talks. Those for the parameters and the parts stay beside an answer or a problem nobody has read yet too: they are for the hands, whatever the assistant is doing. The answer is itself a way into the conversation.
- Going from one panel to another is one tap.
- On an upright phone a panel covers the lower half and the model stays usable above it. Where the window is wide enough, as on an iPad and on a phone on its side, it stands beside the model.
- What changes in a panel changes in the model at the same moment, and in the room.
- What closes a sheet or a panel is a cross at its top left, everywhere (D233). Where something lies beneath, the arrow back has its place (D1110). A sheet gets it from `.closes`, and a panel beside the model from `PanelHeader`. `scripts/lint.sh` refuses one drawn by hand. A row at the bottom, such as the search, still ends with its way out.
- What acts on everything in a panel is a button at its top right, such as "Reset all" for the parameters. It is pale while there is nothing to do, and asks first if something would be lost.
- A size stands with its unit, `80 mm` or `60°`, when the model says what it counts, and bare when it does not. A person may type any unit of the same kind. What cannot be meant stays in the field with the reason under it, and nothing changes (D472).
- Touching a part in the model marks its row in the list, and touching the row selects it too. The parts of an assembly each turn beside their name, as the projects do in their list.
- "Turn on physics" is in the menu under the name, and in the menu bar of a Mac and an iPad. It never stands on the model's own screen, because it is wanted now and then and not all the time. While it is on, Start over, Put back and Keep stand over the bar, one finger on a part pulls it, and one finger anywhere else turns the model. They give way to "Show whole model" and to a question (D335).
- A finger on the model follows one rule, with physics on and off (`touch_step`, D621 to D627). What can move answers as the finger lands. A finger that rests there has the part, which is felt before anything moves. What is in a hand has its colour, a ring where it was taken, a line to the finger and its name and value beside the finger. How far its joint can go is drawn through that ring, faint from the landing and whole in a hand, with a stop at each end (D627). With physics on a drag pulls at once. Without it a drag turns the view, so that nobody changes a model by looking at it. The rule and its proofs are in the core, and the viewer, the room, a pointer and a pull that the assistant is asked for all run it.
- The hand feels three things, each something the person did: it has the part, the part can go no further, a value was set. Each has a twin for the eye. What the model does by itself is never felt.
- What a project asks of its model is in the menu under its name, called after what it finds out: "Check heat". With several questions it is "Checks", with a list. With a result on the model a finger reads a value and selects nothing. The scale stands over the row, with its unit, and says how many times larger bending is drawn. Results opens every number with its limit and what was assumed. No result says "safe" (D373 to D376). What the assistant sees of a simulation stands in its step as it is taken, with a few words under each picture (D415).
- A tap on a part in the list shows it alone, as large as fits, and "Show whole model" leads back, as does a second tap on the row. While a panel is open that is a small button at its top right. When the panel closes it grows into one with words over the bar, and it shrinks back when a panel opens. The rest fades and nothing jumps. A tap in the model only selects, or lets go of what is selected.
- A tap in the model selects as the finger leaves, and never waits to see if a second one follows. Two taps show the whole model and leave what was selected before. The name of the part stands beside the place while the parts list is closed, and another tap on the part lets go of it (D1330, D1331).
- A part that is there several times is one row with its number at the end, as in "Bolt × 8". A tap shows all of them, and the arrow beside the number lists each. A new list of things that repeat does the same.
- The weight of the whole stands above the parts, and that of each under its name with its material. What is missing from a sum, or assumed, is said in the line below it and in the number itself: "at least 220 g", "about 220 g" (D338).
- Every part ends with the sign of its checks, and a tap on it opens them. A row above the parts says it for the whole: "10 of 12 checks pass". The same page opens from "Checks" in the menu under the project's name, and nothing of it stands over the bar (D564, D565). Each sign has a shape of its own, and "All pass" is said only when nothing is open, left out or without a check.
- A model written as steps shows its parts above the steps if it has any of them more than once. The heading hides them, so that the steps are never far.
- Versions of one model are compared side by side (`ComparePage`, D265): to one scale, turned together by one finger, each with its name, its size and Keep. Everything else about a model is done on the main screen.

### Columns

A window is shared out into columns: the list at the left, the model, and a panel at the right. `top_rows` in the core says which are there and what stands in the row of each, with proofs for every window and everything that can be open (D1110). This goes for whatever comes to stand beside something else.

- **Each column has one row of buttons at the top and one at the bottom**, level with those of its neighbours. No column has a second row, and nothing of one column stands in the row of another.
- **A control stands over what it acts on.** The project's name is in the middle of the model's row, and what changes the model is beside it. What acts on everything in a panel is at the panel's top right.
- **The way out of a column is at the start of its own row**: one button and never two. It is the cross (D233), or the arrow back where something lies beneath in the same column (D249), as in Apple's sheets of several steps. A session's menu then closes the column at once. The list has the button that hides it at its end.
- **The button that opens a column stands at the near end of the row beside it, and goes while the column is there.** "Show projects" is at the model's left and the button for all sessions at its right. The buttons of the panels in the bottom row are the exception: they stay, and show which one is on.
- **A control moves only when its column does.** Going from one panel to another rearranges no other row.
- **A name keeps its room**: 96 points in the model's row and 172 in a panel's. What does not fit goes into the title's menu, or out of a session's pill, before the name is cut.
- **A column is plain canvas behind a hairline**, not glass and not a card, and the model is never underneath it. Its width is the core's.
- **Where there is no room beside the model** the list lies underneath, a panel is a sheet and a session is a screen. Each is then the only column, and has the only row.
- **A new column** gets its row in `top_rows`, with its proofs, before it gets a view, and is drawn by `PanelColumn` with `.headed`. CI photographs it on an iPad on its side and upright, beside another app, and on a phone on its side.

### Windows of every shape

- Never ask which device it is. Ask how much room there is: `columns` and `top_rows` in the core share out the width, and `window`, `isPanelBeside` and `isLow` in the environment say how it went.
- An iPad window can be as narrow as a phone, and a phone on its side is wide and very low. Look at both.
- In a low window the words and their controls come before pictures, the name and empty space.
- The keyboard covers a window and does not make it smaller. Nothing beside the model moves because somebody types.

### Rows of buttons

- A screen, and each [column](#columns) of a wide one, has one row of buttons at the top and one at the bottom, at the same heights everywhere. A button never moves up or down from one screen to the next.
- The system places the buttons of a navigation bar. A row of our own takes the same measures from `topRow` and `bottomRow` in `App/DesignSystem/Rows.swift`, and adds none of its own above or below.
- Every button in them is `Theme.target` high.
- Buttons that belong together share one capsule. In a navigation bar the system draws it around a `ToolbarItemGroup`; in a row of our own it is a `ButtonGroup` of `GroupButton`s, such as those at the left of the bar over a model. What is on is a filled disc inside the capsule. A button that stands alone, such as the way out, is a `RoundButton`.
- Between the two rows there is only the model. Nothing is stacked below the top row or above the bottom one: no hint, no second row of buttons, no card. There are two exceptions: the way back from a part shown alone (`WholeModelButton`), because without it the rest of the model would seem lost, and “Stop” while a board on the desk may move (`BenchStop`), because it has to be under the hand whatever is open.
- What a row holds follows what is going on. Over the drawn model the top row has the name and what was done, in the room the size and "Place again". Over a conversation, which covers the model, it has the name and one button for all sessions, with a dot when one waits for the person, until they stand beside it. Undo, redo and the room come back with the model. The bottom row has the composer, and in its place what is heard, what is being done, what the assistant answered or what went wrong.
- The title of a page in a project is a pill in the middle of the top row (`titlePill`), as high as the buttons: the project's name over the model, over the conversation and in the room, a session's name, and "Threads" (D252). No page writes its title large over its content. A sheet and a panel are not pages, and have plain words.
- A button on glass that opens a menu is a `MenuButton` with `.glass(in:)` on the outside. The system cuts a picture of the button when the menu closes, and glass in it would lose its edge (D579). What a long hold opens a menu on takes `.holdMenu`.
- A title of our own goes into the bar with `.barTitle(between:and:)`, which is told the buttons at both sides. A longer name ends in dots and never goes on beneath a button (D579).
- What does not fit goes into the title's menu (`ProjectTitle`). The buttons that stay are those that are pressed often, and the way out. Where the model is narrow the way to the room goes there too (`top_rows`). What is rarely changed there, such as the lines on edges and the grid, is one step further, in "View", named as in a menu bar.
- Words in a row are two lines at most, and a tap shows all of them. For a problem that is the conversation, never an alert: there a card over the bar has the whole sentence and the buttons that put it right (`RemedyCard`, D545). A page without a conversation shows the same card at once. While credit is coming in it says how far that is, and it says with a tick when there is enough (D581).

### The name

- `Wordmark` writes Rev0 in our raised letters. Use it where the name stands for the app and the place is wide: the list, the page of projects, the first screen, About. In a sentence it is plain text.
- The R0 mark is for square places, such as the icon.
- One of them on a screen is enough.

### Something underneath

`SlideOver` in `App/DesignSystem/SlideOver.swift` moves a whole screen aside to show what lies underneath it. Use it for a place to go from the whole app or a whole screen, like the project list, and a panel or a sheet for something about what is open.

- The screen moves as one piece, with its bar and its buttons. Its edge stays in sight, pale and round as the phone's own, with a hairline and a faint shadow.
- Place, paleness and what lies underneath follow one number, so they never drift apart. The finger holds that number both ways.
- A button opens it, and so does a drag from the left edge. Where nothing else needs sideways drags, one from any place does (`opensAnywhere`). Over a model only the edge does, because a drag there turns the model.
- A tap or a drag on the edge that is left closes it. So does the escape gesture of VoiceOver.
- What lies underneath exists only while it can be seen. In a window with room it stands beside instead (`isEnabled`).

### Projects

- The app starts on a page with every project as a picture, pinned ones first. Before the first project it starts at a new one.
- One list, by name, each with its model turning beside it: pinned ones first, then the latest, with "View all" for the rest. "Projects" at its top leads back to the page, "Examples" to that of the examples, and "Artifacts" to everything that was written down in any project.
- At the top right of the page are the search and the choice of what is shown, in one capsule. The search puts its field where the bar to ask in was, above the keyboard, and looks through every project whatever is left out otherwise. The choice says which projects are shown and how they are sorted, and its symbol is filled while some are left out.
- "Select projects" in the same menu marks several, to pin or delete them at once. The row at the bottom then holds what can be done to them, and the way back.
- A long hold on a project, in the list or on the page, picks its picture up and shows it on a card with what can be done to it. A tap on the card opens the project, and a touch beside it puts the picture back.
- A tap on a project on the page takes the same picture straight to the viewer, without the card.
- The examples are a page of the same parts (`PiecePage`, `PieceTile`), under headings. A tap opens a copy, and a long hold shows the card with that one action. A new page of models uses these parts too.
- It is one picture all the way (`ProjectFlight`): it grows out of the row, turns to its first side, and ends where the viewer draws the same model. Only a picture that is large enough makes that journey. A row's is not: a tap in the list opens the project behind the list, and the screen comes back with the new model on it. Never cut from one picture of a thing to another when one can become the other.
- On an iPad it stands beside the open project and can be put away. In a narrow window it makes way while a panel is open. The account is at its lower left and a new project at its lower right.
- On an iPhone it lies underneath. The open screen [moves aside](#something-underneath) to show it.
- The open project is marked with a grey field. Changing to another is one tap, with nothing in between.
- Projects of other devices are in the same list and look the same. The first tap downloads one, and its row says so while that takes a moment. There is no button to sync and no sign for it.
- When two devices changed the same thing, the model goes on with one of them, and a card above the bar has a picture of each. A tap on one is the answer. The card can be put away, and nothing waits for it.
- The question before a deletion says where the project will be gone: here, or on all devices.

### Settings

- A list of parts, each with a symbol and one word. A part that holds one choice shows it at the end of its row.
- On a phone a part opens its page. On an iPad the list stays on the left, and something is always open on the right.
- Every row does something or says something true. A part with nothing in it is not listed.
- Changes count at once. There is nothing to save, so closing never loses anything.
- What most people never need is behind a switch in Feature flags, off at first, and adds nothing anywhere until it is on (D224).
- Outside the app a project has one notice at most for itself, and one for each thread that needs the person or failed: Finished, Needs you or Failed, with the thread's title. It comes only while the person is away and goes when they are back (D286).
- What belongs to one project is in that project's settings, under its picture and name: General, Setup and Usage. General runs from the name and the link to share, through the pin and the facts, to the reports and Delete. The name is changed there and in no menu.
- A project's usage is its totals, one bar of its tokens by kind, and its sessions, the largest first (D256). The four colours of the bar are used nowhere else, and each stands beside its name.
- All work in a project stands still when it is put on hold there, not by a button over the conversation (D227). While it is, one row with “Go on” takes the place of the composer.

### Conversation

- It lies over the model behind a thin veil, so the words and the thing they are about are seen together.
- The person's words are in a pale teal bubble on the right, everyone else's in a grey one on the left, with no name or picture.
- [Where everything stands](#where-things-stand) comes from the core. A view in a conversation has no measures of its own.
- Words keep a contrast of at least 4.5 to 1 over the darkest and lightest model. With Reduce Transparency the veil is nearly solid.
- A long hold on an answer names the model that wrote it and offers Copy, Show steps and Report. Neither stands in the conversation itself, so the words stay the quietest thing there.
- Everything that can be done to a message is under a long hold on it (D215), which lifts the bubble as it is. What the person sent offers Copy. A message that waits offers Send now, Edit and Copy, and its paleness alone says that it waits. There are no buttons, rows or explanations under messages, except where the work cannot go on without the person.
- A new reply does not pull someone away from what they are reading. A round button with an arrow takes them down.
- In the project's own conversation, once sessions share the work, only the person and the assistant speak. Everything the app adds is a sign: a mark, a name, a count or a clock, never a sentence (`line_form`, D247). A tap or VoiceOver says the rest.
- What sessions wrote to each other is one grey line, however many messages there were. In a session it says from whom and to whom, and what the project's own assistant sent is "From coordinator (Desk tidy)", with the project's name. In the project's own conversation it is only the name of the one, or the count: "4 threads", on an arc down from the message that sent them, the other way round than the arc over an answer. A tap opens them in a drawer: which way each went, when, and its first lines.
- Long words show their first lines, the last one fading, with "Show more". Never fold what would only hide a line.
- The agents beside the assistant are threads when the team is Threads, and sessions when it is Workers. `TeamWord` has the word, and no screen writes it by itself. This guide says session for both.
- No turn ends without words for the person (`closing.rs`). A model that says nothing is asked once more, and then the app says what was done.
- A session that was started is named in full over the answer that tells of it, each in a line of its own on one arc. The person has not heard of it before, so it is never only counted. A tap opens it.
- Over an answer an arc holds the sessions it rests on: those that reported and those it names. One is named, several are counted ("3 threads"), and a tap opens the session or the list. No symbol and no state stands on these lines.
- In a conversation whose work is shared out, only sessions stand between the messages. What the assistant did beside that, such as a saved memory or a change of its own, is under Show steps, and the memory itself is on the page of all sessions. A session, and an assistant that works alone, has its "Worked for" line.
- A message of the person's that an agent passes on stands in the other conversation as theirs, word for word and with its pictures. Under it an arc and "Forwarded from" say where they wrote it, and a tap goes there. The app copies the words; a model never writes in the person's name.
- [A question](#questions) is a card of its own, in the session that asks and in the main conversation.
- A session that is named in an answer is a small teal label in the assistant's own words, with a speech bubble before it, and a tap anywhere on it opens the session (D246). A link to somewhere else has the same teal, and a line under it instead of a label. A name that belongs to no session stays plain words.
- An answer with headings has a bubble for each, so that "Done", "Still working" and "Needs you" are seen before they are read. In a list the words stand in line and the marks beside them.
- Pictures that were sent stand over the words of their message, large when there are few.
- What the assistant saw stands in one row that moves under a finger: under the last of the steps that follow one another, and while it works under all of them, with the newest in sight. The next picture is always cut at the edge.
- A tap on any picture shows it as large as the screen, with the others of its message or work a swipe away (`Slideshow`). This also goes for a message that is still being written, where a picture that was drawn on is changed in its place. At its top are the way out, the name with "2 of 4" under it, and the pencil and share (D580). It zooms under two fingers, it opens with that row, a tap leaves the picture alone on black, and it flies out of its small place and back into it. Pulled down it follows the finger, with the page seen again behind it: let go on the way out it closes, on the way back it stays (D1450). A finger that moves a zoomed picture or draws does not pull it. What was drawn on goes into the message that is written next, and the original stays as it was. A long hold on what the assistant saw shows the model as it was then.
- On the way up "Previous message" leads to the start of the message above. On the way down it is gone.
- Answers are read as Markdown by the system, and `SaidWords` draws all that a model commonly writes: tables, lists in lists, numbers, boxes to tick, quotes, code, lines across, links and words that are struck out. No sign of it is ever seen, also while the answer is still coming in (D235).
- An answer that is being written fades in along its lines, and its bubble grows with it, in every conversation alike (D1100). While words come, nothing of the app's own stands under the bubble: no wheel, no tasks, no line. A view never shows words that arrive by itself. It gives them to its `Pen`.
- A formula is set as in a textbook and never seen as it was written (D590): among the words, or on a line of its own when it was meant so or is too wide. A long one goes on in the next line after `=` or `+`, or moves under a finger. This goes for whatever a person, an agent or a report says. A notice, which has only letters, says `0.0254 × 9.81 ≈ 0.249 N`, and VoiceOver hears it in words.
- [A table](#where-things-stand) keeps its short columns whole and breaks the lines of the long ones. One that is still too wide moves under a finger, to the edge of its bubble. VoiceOver hears a row at a time, each value with the name of its column.
- What is written in one session and not sent waits there while the person looks at another.
- New words never move a conversation under somebody who reads further up. Only one that stands at its end follows them. A long one opens with its last part, and what was said before comes above it on the way up, without moving what is in sight.

### Marks and lines of sessions

One sign stands beside a session's name wherever that is. Each has a shape of its own. `session_standing` works out which from what the session does, and nothing keeps it (D800). Resolved is a switch beside the four others (D801). The rows below stand in the order of the headings.

| Sign                        | Means                                                     | Heading   |
| --------------------------- | --------------------------------------------------------- | --------- |
| Question in a disc, orange  | It asked the person something                             | Needs you |
| Exclamation, orange         | Its work ended without a result, and the card says why    | Failed    |
| The system's wheel          | At work, or the person's words wait for a free place      | Working   |
| None, the column stays free | It rests: it finished, was interrupted, or has tasks left | Idle      |
| Tick in a filled disc       | Somebody said that it is done with                        | Resolved  |

Paused, Stopped and Done are no words for a session, and no sign is a pause. The line under the name says what the sign does not: “Interrupted”, “Tasks left”, “Waiting for “Lid””.

A task has an empty ring, the wheel only while its session works, half a disc where the work goes on, and a tick. In a resolved session what is left is struck through (`task_sign`).

What passes between sessions has one of three forms (`passed_place`), also when one answer has all of them.

| What passed                                  | Where it stands                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| A session was started                        | Its full name over the answer that tells of it                             |
| A report or message came from one it started | Over the answer, counted when there are several                            |
| Everything else                              | One quiet line, in the form of the table below. A tap shows them all       |
| A message that did not arrive                | In that line, with a sign of warning. One for nobody makes it "2 messages" |
| A message of the person's, passed on         | Their bubble, with "Forwarded from"                                        |
| A question                                   | A card                                                                     |

The app's own lines between messages have a form that depends on whose conversation it is (`line_form`). A new kind of line does not build until it has a place in this table.

| Line                   | The project's own, with sessions at work | A session, or an assistant that works alone |
| ---------------------- | ---------------------------------------- | ------------------------------------------- |
| What sessions wrote    | "Lid" or "4 threads", on an arc          | "3 messages from 2 threads, sent to Lid"    |
| What goes on now       | The system's wheel and the time          | The same, with "Rounding the edges"         |
| What was done          | Not there. Under Show steps              | "Worked for 8s, 3 steps"                    |
| Where a session stands | Not there                                | "Desk tidy › Lid"                           |
| What became of it      | "Interrupted", "Model: Sonnet 5.6"       | The same, and "Waiting for a free place"    |

Work that was left open when the app was closed has one card for all of it, in the main conversation: “Rev0 closed while 3 were at work.”, with “Go on” (D816). Over the model the bar says the same in a line.

What went wrong stands on a card over the bar and never as a message (D808). It goes when the work goes on. What can still go on always has Resume on it, and “Change model” beside it where that may help, which goes on by itself once one is picked. Put away, the card stands at the end of its conversation, and the session stays Failed. A thread shows its own. No message covers the screen for it (D545).

Names on one arc belong together, so 4 points lie between them (`SESSIONS_BETWEEN`), and the line beside them is one line without marks where the rows meet. Each name can be tapped over the whole width, 24 points high, which is the least that WCAG 2.2 asks for.

- The way back from a session leads to where the person opened it: the project's conversation, the page of all sessions, or another session, and from there on to where they were before (D249). Nothing they did not open lies in between. On a wide screen the page stands beside the model, and at the left while a session is open.
- It has a heading for each way to stand, and a session is under the one of its most urgent part. At the end of a row stand the thread's model and its age. A dot says that something ended there that the person has not seen. The button to the page has one while a thread needs the person or failed. What is resolved is folded, and so is what the project remembers, because the sessions need it more often than the person does.
- A long hold on a row of that page shows the end of its conversation, with its sign and where it stands, over what can be done to it: open it, rename it, pick its model, resolve or reopen it, stop it (D250). It is the same conversation as on its page, without the place to write, and what is new there stays new. The project's own conversation has the same.
- No screen shows what a tool was given. Each tool has its words in `words(for:)`, or the app does not build, and a tap leads to the session or unfolds what was said.

### Questions

- The card is as wide as an answer, on paper with a hairline. In the main conversation its first line names the session that asks, with the same teal label as in an answer. A tap opens the session.
- One question at a time. It makes sense to someone who has read nothing else, and says what the answer changes when the answers do not.
- Two to four answers to tap, each with what follows from it. The one the assistant would take stands first and is marked "Recommended", and nothing is chosen beforehand. Other words are always possible.
- Once it is answered, the question and the answer stay and the rest folds away. A tap on the question or the answer opens it again, without moving the question. The answer is a filled row with a tick, in the same weight as the question, because there is nothing left to choose.
- A small line under the answer says how it was settled and when: "Chosen · 7:24 AM", or who answered when that was not the person. When an agent has it, the card says that too, and the person can still answer.
- An answer taken from what the person wrote elsewhere has "Forwarded from" under it, with the arc, and a tap goes there. A question the person gives to another session stands there in the same way.
- "You decide", "Ask another thread" (or session) and "Change the answer" are under a long hold (D215).
- It waits for as long as it takes. No question times out, and none answers itself.

### Where things stand

`core/src/protocol/spacing.rs` has every measure of a conversation and of the pictures in the composer, with proofs (D230). `Talk` draws both the project's conversation and a session from one list of parts, and asks the core for the room between any two. Change a number there, never in a view.

| Rule                                                     | Measure                                                                                               |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| What belongs to one message is closer than anything else | 8 within a message, 16 to the next from the same side, 24 when the side changes                       |
| Sessions are nearest to their own message                | The arc ends 5 from it. Nothing comes between the words and the arc                                   |
| An arc grows from the bubble it belongs to               | At the left under an answer, at the right under the person's words. Above for "came from"             |
| Words of a list stand in line                            | 24 in, with the mark in that room. 8 between its lines, and between the bubbles of one answer         |
| Bubbles                                                  | 16 from the edge of the screen, words 16 and 12 inside, corners 22                                    |
| Whose words they are is seen at once                     | The person's leave at least 36 free at the left                                                       |
| Everything that can be tapped is at least 44 high        | The line of sessions is 36 beside its message, and 8 more on the side away from it                    |
| Room for a finger looks empty, so it counts as space     | A quiet line leaves 12 free above and below its words, and that much less stands around it            |
| A corner inside a corner follows it                      | Pictures stand 8 inside the card of 26, so theirs are 18                                              |
| An answer to tap lines up with its question              | A card's words are 20 inside it. An answer lies 4 inside, with corners of 22 and its words 16 further |
| A row that goes on looks as if it did                    | Pictures are 80, or a little more or less so that the last one in sight is cut near its middle        |
| Pictures of a message end in line                        | Rows are 288 wide: two of 141, or three of 92, with 6 between. Three rows, and then "+3"              |
| Done and going on line up                                | One square of 20 for every mark, and the words 8 from it (`Marked`)                                   |
| A number in a table is never broken                      | Only the widest columns give way, none below its longest word (`table.rs`). 16 between columns        |
| Folding is worth a tap                                   | Six lines of the person's words, four of a message between sessions, and at least two more            |

`core/src/protocol/page_rows.rs` has the same for a page of rows (D790):

| Rule                                                    | Measure                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The top of a page is as open as the room between groups | 24 are seen above the first words, and above each heading (`.plainRows(underBar:)`) |
| A heading belongs to what is below it                   | 16 are seen between it and its first row, and between two rows                      |
| A mark is level with the first line of its row          | `MarkedRow` places it, however many lines follow                                    |
| What is at the end of a row is in its middle            | A wheel, a sign and the system's arrow are level there (`MarkedRow`)                |
| A wheel among words is in the middle of their line      | `Wheel`. The system's own would stand on the line, and too high                     |
| A card over the bar has one edge                        | 16 inside it all round, 12 from its words to its buttons (`NoticeCard`)             |

In CI every photographed conversation and every `MarkedRow` is measured on screen, and the job fails when a part stands elsewhere (`App/App/Ruler.swift`).

### The room

- The room is another view of the same project, not another mode. The composer, parameters, parts and conversation are all there and work alike.
- The object stays where it was put. It moves only when a person moves it.
- It should look as though it stands there: right size, right light, a shadow where it touches.
- It is lit from where the room's light comes, and always bright enough to see its colours, in a dim room too.
- Controls are few, dark and clear of the edges. The picture is the screen.
- There are no instructions over the picture. When the camera cannot see, the title says so in a few words.

### Voice

- Show that the app is listening from the first moment, and show the words as they are heard.
- Speech stops the assistant's speech. A person never waits for it to finish.
- Spoken replies are shorter than written ones, and everything said is in the conversation afterwards.
- Everything that can be spoken can also be typed.

### Empty, waiting and wrong

- **Empty**: say what will be here and how to begin, in one line, with the control for it in reach. Only the page of a new project says more: what to put into a request and what Rev0 can do, to be read and not tapped (D269). Such words are a `Vacancy`, and `Filled` draws them in place of the rows, never over them (D790). Count every row of the page, not only those it is named for.
- **Waiting**: under a second, show nothing. After that, say what is happening. Keep the last good model on screen.
- **Wrong**: say what happened and what to do next, beside the thing it is about. Keep what the person typed. An alert is only for something that concerns the whole app.

## Words

Write as a helpful colleague at the next bench would speak.

| Do                                                         | Not                                     |
| ---------------------------------------------------------- | --------------------------------------- |
| "I made the walls 2 mm so it prints well."                 | "Successfully updated `wall_t` to 2.0!" |
| "That needs a connection. Your model is safe here."        | "Oops! Something went wrong."           |
| "Delete project"                                           | "OK", "Confirm", "Submit"               |
| "Ask for a change"                                         | "Type your prompt here…"                |
| "It exists only on this device, so this cannot be undone." | "Are you sure?"                         |

- Short, active and in sentence case. No exclamation marks, emoji or jokes about failure.
- A button says what it does, and the same word is used for the same thing everywhere. The list is called Parameters in the button, the title and the assistant's replies.
- Use the word for the object, not for the software: "hole", "lid", "2 mm deeper". The kernel list is the one place for technical names.
- Say "I" only for the assistant. The app itself speaks without a name.

## Where Rev0 differs from Claude on purpose

| Claude                                                                       | Rev0                                                                                                         |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The conversation is the main thing on screen                                 | The model is. The conversation comes when it is called                                                       |
| Its own typefaces and a warm palette                                         | The system typeface, black, white and paper                                                                  |
| Its lead designer likes some friction, with Claude asking questions back [6] | Acting first is kinder here: a shape on screen is a quicker question than a written one, and Undo is one tap |
| One interface for almost any subject                                         | One subject, so controls can be exact: sliders, parts and hands on the model                                 |

## Before you call a screen done

1. Cover the text. Is the one main action still obvious?
2. What can be removed? Try it.
3. Is the model visible, and is it the most colourful thing there?
4. Can everything on it be asked for, stopped and undone?
5. Read each sentence aloud. Would you say it to someone?
6. Look at it in light, dark, the largest text, Reduce Motion, Reduce Transparency, on an iPad, in a window half as wide, and on a phone on its side.
7. Look at it empty, waiting, failed and with far too much in it.
8. Go through it with VoiceOver. Is every control reached and named? Can what takes a drag be done with an action, and is what arrives by itself read out?
9. What each sheet, cover and popover shows has its own `.environment(app)`. On a Mac the system builds it before it inherits one, and the app would crash.

## Sources

Read in December 2026.

1. Anthropic, [Claude is a space to think](https://www.anthropic.com/news/claude-is-a-space-to-think). The notebook and chalkboard, no advertising, and why time spent is not the measure.
2. Claude Help Center, [Use voice mode](https://support.claude.com/en/articles/11101966-use-voice-mode). One conversation for text and voice, and interrupting by speaking.
3. Anthropic, [Our framework for developing safe and trustworthy agents](https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents). Stopping, oversight and the right level of detail.
4. Anthropic, [Claude's constitution](https://www.anthropic.com/constitution). Honesty, respect for people's choices, reversible choices, no needless caveats. It is about how Claude behaves, and we apply it to an interface.
5. Geist, [Anthropic](https://geist.co/work/anthropic). The studio's account of the identity and its component library.
6. An [interview with Joel Lewenstein](https://www.fastcompany.com/91519289/inside-anthropics-biggest-design-choices), Anthropic's head of design, in Fast Company. We could not open it and rely on other people's summaries.

The section on words, and the rule that one thing is memorable and motion answers a touch, also draw on Anthropic's [frontend design skill](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md). It is advice to Claude about designing for others and not a description of the Claude apps.
