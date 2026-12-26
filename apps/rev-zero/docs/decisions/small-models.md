# Decisions: small models

## D165: A request that only changes parameters is answered on the phone, whichever model is chosen, and nothing is sent. The decision model of D60 says which parameter a few words mean and which way it goes. The core reads the numbers from the words and works the value out

"Three millimetres thicker" needs no language model, no network and no account. The model never writes a value, so it cannot make one up. When a word is not understood, a number is left over or a value does not fit its range, the assistant gets the whole request, as before.

## D166: A quick change is one undo step, says what it changed, and offers Undo and "Ask the assistant"

A small model misreads now and then. Being wrong costs one tap, so it may act when it is likely right and need not be certain. If the model does not build with the new values, they are taken back and the assistant is asked, unless the person has changed something since.

## D167: New features look for a decision before they ask a language model (`Decider`, and rules in the core)

It answers at once, works offline, costs nothing and keeps what was said on the device. A language model is for what must be designed, written or explained.

## D168: Commands to the app, and questions it has measured the answer to, are answered on the phone in the same way. The decision model says which of 25 commands is meant and which part, value or project it names. The core finds a new name in the words and writes the sentence

"Undo", "dark mode", "how tall is the tray?" and "show me the handle" need nobody to think. A number in an answer always comes from the model on the screen. What cannot be reversed, such as deleting a project, is not among the commands, and the reply offers "Ask the assistant" for words that were read wrongly.

## D169: While the assistant starts on something new, the phone looks for an example that already is what was asked for, and offers it

A finished model is there at once and costs nothing. The offer stands beside the assistant's work, which goes on, because an example can be right by its name and still not be what the person had in mind. It ends with the request, since taking it stops that work.

## D175: While the kernel is on Auto, the phone decides whether a new model is best made in OpenSCAD or as exact shapes. The assistant is told which, and gets only that kernel's guide

Choosing between two answers needs no language model (D167). It has to be nearly certain, or the assistant chooses from both guides as before. Nothing is refused: the choice is advice, and the other guide comes back as soon as the open model needs it. A request with pictures is left to the assistant, because the words do not show them.
