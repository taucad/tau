# Columns

## D1110: Each column beside another has one row, over what it acts on

The owner sent two pictures of an iPad with the sessions open at the right. There were two rows of buttons on that side, one under the other.

**Why.** The panel stood inside the model's `NavigationStack`. So the system's bar was as wide as the model and the panel together. Its buttons, which act on the model, stood over the panel, and the name of the project in the middle of both, 180 points beside the middle of the model. The panel's own row came beneath and took 64 points of its height, a sixth of the window on a phone on its side. The list at the left was outside the stack and never had this.

**What there is now.** The panel is a column of its own outside the stack (`PanelColumn`), as the list is. Each column has one row. [The design guide](../../DESIGN.md#columns) has the rules, and `core/src/protocol/top_rows.rs` decides them.

- The system's bar is as wide as the model, with its name, undo, redo and the room.
- The button for all sessions goes while they stand beside the conversation, as "Show projects" goes while the list is there.
- The list, while it shows the sessions, lost its cross, which closed another column. It has the button that hides it.
- Where the model is narrower than 352 points, the room's button goes into the menu under the name, so the name keeps 96. An upright phone 320 wide is among them.
- In a session's pill the count gives way before the name is cut.
- The arrow back takes the place of the cross where something lies beneath, and "Close threads" is then in the thread's menu. Both stood beside each other at first (D249), which the owner found a bit off. Apple's page on sheets shows a cross at the first step and the arrow in its place at the next. It costs a tap to close a deeper thread, and gives its name 52 points more.
- The escape gesture goes one step back in a session, where it closed them all.

**Weighed and left.** One bar across the window puts five buttons over the panel and takes its cross from its corner (D233). The system's inspector decides by the kind of device and not by the room there is. A floating card needs glass over a model that turns, or a card in a card. Tabs in the panel's row would repeat the buttons at the bottom.

**Proved** (`core/proofs/src/top_rows.rs`), for every window from 320 to 10,000 points and everything that can be open:

- The columns and the hairlines between them are exactly as wide as the window, and none lies over another.
- What a row holds fits into its column beside a name of at least 96 points over the model and 172 in a panel, and the title is clear of the buttons.
- Nothing stands in two places. The button that opens a column is there exactly while the column is not.
- A button goes into the menu only where the name would have less than its room, and the way back from the room never does.
- What is open has one way out at the start of its row: the arrow exactly when something lies beneath, and else the cross. Going back always comes to the cross.
- Going from one panel to another changes nothing in any other row. Opening one changes the model's row only when its width changes.

**Not proved, but measured:** that the system's bar is no wider than its column, and that the rows are level. `DemoRows` looks at every view that CI photographs, and a view that breaks it fails.

**Not proved at all:** that it is pleasant to use. That is the owner's to say.
