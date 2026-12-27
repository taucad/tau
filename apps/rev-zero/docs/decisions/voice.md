# Decisions: voice

D55 to D57 are in the table of [the charter](../charter.md).

## D58: Before a spoken request reaches the assistant, the phone decides whether it was said to the app at all. The decision model of D60 judges the person's last words, and `heeds` in `core/src/protocol/talk.rs` passes them over only at 97 chances in 100, never twice in a row

The microphone stays open while other people are in the room, and the voice model sometimes takes “dinner is ready” for a request. That would start work, or stop the work that goes on. Not listening to the person is worse than working for nothing, so without a decision the app listens, and whoever says it again is heard. What was passed over is not kept in the project.

## D214: Dictated words go only when all that was heard is written down

The owner said “for testing purposes” and “for testing purp” was sent. The recogniser writes a word a moment after it is said, and send ended it at once, with that moment's sound still unread. Now `dictation_step` in `core/src/protocol/dictate.rs` decides:

- **Send** keeps the microphone open for 0.3 seconds more, closes it, waits until the recogniser has written everything, and only then sends. The row shows a wheel meanwhile, and the cross still cancels.
- **A pause** first has the recogniser catch up with the microphone open. If more words come, the person was still talking and it goes on listening.
- **If the recogniser fails**, or writes nothing for 8 seconds, the words go to the composer with a note that some may be missing. They are neither sent short nor lost.
