# Text and colour in Rev0

Never pick a font, a weight or a grey. Say where a text stands and what it is for, and `../core/src/protocol/style.rs` answers (D234). [The design guide](../DESIGN.md#choosing-a-text-style) has the graph and reasons.

1. **Where does it stand?** Put `.surface(…)` on the container: `.bar` for a row shared with buttons, `.talk` for a conversation or the card to write in, `.rows` for our own rows and tiles, `.page` for what the system draws (also when nothing is said).
2. **What is it for?** Put `.styled(…)` on the text: `.figure`, `.title`, `.heading`, `.name`, `.words`, `.action`, `.choice`, `.detail`, `.count` or `.hint`. A symbol beside it takes `.mark(beside:)`, one for a problem `.warningSign(beside:)`, one alone `.symbol(in:)`.
3. **How does it stand now?** Add `.back` for what is done, not begun or said to somebody else, `.problem` for what is wrong or waits for the person, `.filled` on a button filled with ink.

- Corners, lines, fills: `Theme`, from `Corner` and `Shade` there.
- Glass: `.glass(in:)`. Menus: `MenuButton` and `.holdMenu`, with the glass outside. A title in the bar: `.barTitle` (D579).
- Where the system draws the text (a `Form` row, a navigation title, a menu), leave it alone.
- If a result looks wrong, the role is wrong, or a rule is. Change the rule, with its proof, never one view.
- State changes colour and nothing else, so no line breaks elsewhere. Never say something with colour alone.
- A new role or surface needs a text that none of the others describes, and a line in `Specimen`, which CI photographs (`--demo styles`).
- `../scripts/lint.sh` refuses the rest.
