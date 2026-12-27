# Decisions: voice

D55 to D57 are in the table of [the charter](../charter.md).

## D58: Before a spoken request reaches the assistant, the phone decides whether it was said to the app at all. The decision model of D60 judges the person's last words, and `heeds` in `core/src/protocol/talk.rs` passes them over only at 97 chances in 100, never twice in a row

The microphone stays open while other people are in the room, and the voice model sometimes takes “dinner is ready” for a request. That would start work, or stop the work that goes on. Not listening to the person is worse than working for nothing, so without a decision the app listens, and whoever says it again is heard. What was passed over is not kept in the project.

## D214: Dictated words go only when all that was heard is written down

The owner said “for testing purposes” and “for testing purp” was sent. The recogniser writes a word a moment after it is said, and send ended it at once, with that moment's sound still unread. Now `dictation_step` in `core/src/protocol/dictate.rs` decides:

- **Send** keeps the microphone open for 0.3 seconds more, closes it, waits until the recogniser has written everything, and only then sends. The row shows a wheel meanwhile, and the cross still cancels.
- **If the recogniser fails**, or writes nothing for 8 seconds, the words go to the composer with a note that some may be missing. They are neither sent short nor lost.

## D215: Dictation ends only when the person says or taps so

The owner was cut off while thinking, and had to start again. A pause now never ends dictation, and there is no limit on its length. The screen stays on meanwhile. The spoken conversation is not changed.

Besides the taps, spoken commands end it, taken from tools people know:

| Said                                                                              | What it does                                      | Known from                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Send it”, “send message”, “send the message”, “send this message”, “press enter” | Sends, as the button does                         | Siri asks for “send it”; Gboard has [“send”](https://support.google.com/gboard/answer/11197787); [Wispr Flow](https://docs.wisprflow.ai/articles/6391241694-Use-Flow-hands-free) and [Windows](https://support.microsoft.com/en-ie/help/4042244) have “press enter” |
| “Stop dictation”, “stop dictating”, “stop listening”, “stop voice typing”         | Stops, and puts the words in the composer to read | [Windows](https://support.microsoft.com/en-ie/help/4042244)                                                                                                                                                                                                         |

- A command counts only as the last words, with a second of quiet after it, as in Wispr Flow. It is taken out of the request.
- “So that I can send it” and “don't send it” are not commands. `LEADS` in `core/src/spoken.rs` lists the words that make them part of a sentence.
- “Send” and “stop” alone are not commands, because a request for a model uses them.
- If the recogniser changes its mind about “send it” while it writes the end, the words go to the composer.
- The commands are in English. In another language the taps end it.
- Leaving the app, a phone call or a change of microphone also stops it, with the words kept in the composer.
