# Decisions: voice

D55 to D57 are in the table of [the charter](../charter.md).

## D58: Before a spoken request reaches the assistant, the phone decides whether it was said to the app at all. The decision model of D60 judges the person's last words, and `heeds` in `core/src/protocol/talk.rs` passes them over only at nine chances in ten, never twice in a row

The microphone stays open while other people are in the room, and the voice model sometimes takes “dinner is ready” for a request. That would start work, or stop the work that goes on. Not listening to the person is worse than working for nothing, so without a decision the app listens, and whoever says it again is heard. What was passed over is not kept in the project.
