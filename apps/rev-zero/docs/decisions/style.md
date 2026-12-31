# Decisions: style

## D234: A text says what it is for, and the core picks its size, weight and colour

The owner asked for a reasoned graph that picks the font of every surface, kept in code and in AGENTS.md, and then for the same for weight and colour. Every view had picked its own: about thirty combinations of size and weight, six of them fixed sizes, and three greys. A task that went on was semibold, so its lines could break elsewhere when its turn came. The name in the top row was 17 points where the Claude app has 15, and the system's secondary grey had a contrast of 2.9 to 3.7 to 1, below the 4.5 the design guide asks for.

The graph is `text_style` in `core/src/protocol/style.rs`, with three questions: where the text stands, what it is for, how it stands now. The design guide draws it.

- **A role is a step from the words around it, not a size.** So the same row is right in a sheet and in a conversation, and one number changes a whole surface.
- **The sizes 12 and 20 are gone.** They are too near to 13 and 22 to look meant. 16 stays for the conversation alone.
- **The greys are parts of the ink**, 62 and 44 of 100, and let the ground through. On the teal bubble the grey becomes a little teal by itself.
- **Problem is a darker orange on light**, because the system's cannot be read as words there (2.2 to 1).
- **The proofs use the system's table of sizes**, for all twelve settings. A debug build compares that table with the system, and CI fails when Apple changes it.

What the proofs cannot say is whether it is beautiful. `--demo styles` puts every role on every surface on one screen, for the eye.

The screens moved over in steps, because others were at work on them. The conversation came last, and with it what is said went from 17 points to the 16 of its surface. No file picks its own style since then, and `scripts/lint.sh` has no exceptions.

**A symbol alone takes its size from what it stands in** (`symbol_in`), added with the second group of screens: two fifths of the side, at most 34 points, and four ninths where a button is seen smaller than 44. Below the size of any words it is semibold, as marks are. It gives the 17 that the round buttons already had, and leaves more than half of the button free. The symbol does not grow with the text, because the button does not. The system shows a large one when such a button is held.

**Corners, lines and fills** came third (`Corner` and `Shade`). There were six radii and eight strengths of ink, among them 0.06 and 0.07, and 0.25, 0.3 and 0.4 for lines that mean the same. Now there are four radii and five strengths. A line that says something by itself is as strong as a mark, because it has to be seen at 3 to 1, and the edge of a card is that strong when the person asks for more contrast. The dot and the signs of a problem have an orange of their own, not the system's, which has 2.2 to 1 on white. For a day they had that of the words, which looked brown on a small dot. A mark needs 3 to 1 where words need 4.5, so it can be livelier, and the core checks both.

## D252: The title of every page in a project is the same pill

The owner asked for the pill of a thread's page on the project's page too, and for "Threads" in the bar instead of large over the list. The project's name was bare words with an arrow, except in the room, where it had a pill of its own with other margins. With Button Shapes on, the system also drew a line under it.

There is one pill now, `titlePill` in `App/DesignSystem/Rows.swift`. The page of all sessions has it on a phone and beside the model. It is not a button there, so it does not give under a finger. The titles of sheets, and of the panels that are sheets on a phone, stay plain words, because the system writes them.

CI photographs the project and the threads with Button Shapes on, because the line is only seen then.

## D579: Glass is never in what a menu lifts

When the menu of a project's name closed, the pill had no upper and no lower edge for a moment. The owner asked for the cause, and for a design in which this cannot happen anywhere.

The system shows a picture of a menu's button while the menu opens and closes, and cuts it to what it takes for the button. In the top row that is 36 points high. The pill is 44, as high as the buttons beside it, and its glass was drawn in the button's label. So 4 points of it were lost above and below, with the edge and the shadow. `UIContextMenuInteraction` says the 36 itself, and a film of the simulator showed the same pill as the owner's phone.

- **Glass stands under the button and not in it.** What is lifted has only words and symbols. The system still lets the glass move along on the way back, and on film it is whole in every picture.
- **There is one way to draw glass, `.glass(in:)`, and one for each kind of menu, `MenuButton` and `.holdMenu`** (`App/DesignSystem/Lifted.swift`). A menu marks its face as lifted, and glass in there is not drawn at all: `draws_glass` in `core/src/protocol/lift.rs`. A mistake is then missing in every photograph, and not only for a moment on a phone. `scripts/lint.sh` refuses the system's own ways.
- **Proved** (`core/proofs/src/lift.rs`): nothing of a thing is cut, however large it is and wherever the system cuts, as long as its words are kept. With the glass inside, every cut that ends before the glass does would spoil it. The title's words fit into the 36 points at every size of text the top row allows.
- **Not proved, but measured:** that the system keeps those 36 points, and that SwiftUI draws in the order it is told. `--demo title-menu` opens and closes the real menu and fails when less is kept or glass is in the button. Every other photographed screen is searched for a menu's button with glass in it.

**A long name slid beneath the buttons at both sides** for some hours after that. In the top row a menu's button is as wide as its words, whatever width it is offered. The limit had been on the words, and moved to the outside with the glass, where it only changed how much room the page thought the title took.

- **The words keep to their room, and a page cannot leave that out.** `barTitle(between:and:)` is the one way to put a title of our own into the system's bar, and `scripts/lint.sh` refuses the other. A page says which buttons stand beside its title, `title_room` in `core/src/protocol/bar.rs` says how much they leave, and a longer name ends in dots there.
- **Proved** (`core/proofs/src/bar.rs`): in a row of any width, with any buttons and any name, a title that keeps to its room is clear of the buttons at both sides. One that is wider than what they leave would be covered wherever it was put. In a window 320 points wide every page still has a name that a finger finds.
- **Not proved, but measured:** the sizes of the system's buttons, and where it puts a title between them. Every photographed screen is searched for a title beneath a button, and `title-long` and `threads-long` do it with a very long name, also in large text and in a narrow window on an iPad.

A button style that draws the glass was tried too. In the top row the system leaves its glass out.

## D790: A page has rows or says that it is empty, and nothing in a row has a place of its own

The owner sent three screens. "Nothing to take apart" lay over the weight, the checks and a button of a one-piece model. The wheel of a check that runs stood below the arrow beside it. The first row of the threads touched the bar, while the groups below it had room.

**Why each could happen**

- The words for an empty page were laid over the list with `.overlay`, under a condition of their own. It asked for steps, and the list had got other rows since. Six more pages were built like that. The parameters covered worked-out sizes and rules, the licences covered downloaded models, and the checks covered "Show all checks".
- A row aligned to the first line of its words puts anything without letters on that line, by its lower edge. The wheel of a check was in such a row.
- The threads and the artifacts had their rows start at the bar. Their distance from it came from the row alone.

**What there is now**, in `core/src/protocol/page_rows.rs`:

- `page_fill` says what a page shows: rows, a wheel, or the words. `Filled` draws the one and not the others. The words are a `Vacancy`, which is no view, so they cannot be laid over anything. `parts_rows` lists the rows of the parts and calls the page empty from that same list. That a model is in one piece is now a row.
- `MarkedRow` places the mark and what is at the end. `Wheel` is the only wheel, and its middle is the middle of a line of words.
- The room above the first row equals the room above a group.
- A card over the bar is a `NoticeCard`: the remedy card and the one for another version. Its words had 10 points above them and 16 beside them, set in each card. Now the edge is 16 all round (`CARD_PAD`), and the cross stands in the corner, level with the first line, where it no longer pushes the buttons down.
- Over a model, the words of an empty conversation are a bubble where the first message will stand.

Proved: a page with a row never shows the words or the wheel, whatever else is known; the parts are called empty exactly when no row is there; it is never said that there is nothing while that is not known; the top is as wide as between groups, whatever comes first; two things at one spot are level, whatever their height; more lines never move the mark.

The proofs are about the rules. That the screen keeps them, CI measures on every photographed row (`off_by`, to one point), and `scripts/lint.sh` refuses the old ways.
