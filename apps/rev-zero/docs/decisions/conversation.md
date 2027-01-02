# Decisions: conversation

## D188: A long hold on an answer says which model wrote it, and offers Copy and Report

The owner asked to see the model behind an answer, with as little else as possible. Auto picks a model for each request, so the one in the composer now need not be the one that answered then. Each answer therefore keeps the id of its model (`ChatEntry.author`), and the name is looked up when it is shown. An answer from before this says that its model was not recorded, rather than guess. One that the app gave by itself (D165, D168) names Rev0, and one that was spoken names only the company, because the app is not told which model speaks.

It is the system's own menu. It takes the hold that used to offer Copy through text selection.

## D201: A message sent while the assistant works goes in when its tools have finished

The owner asked to be able to write while an answer is under way, with the message held for the shortest time that does not interrupt the work. The composer therefore opens at any time, and the core's `follow_step` decides when what was sent goes in:

- **At the next step.** Just before the model is asked again, everything that waits goes along, after the results of the tools it called. Nothing is cut off, no half-made change is left, and the wait is one answer and its tools at most. A message sent before the first question goes in with it.
- **After the last step.** If the answer calls no tool, the message is the next request and begins at once.
- **After a stop.** Stop ends the work under way, and the message is worked on next. When a request failed, the next would most likely fail too, so the message goes back to the composer.

This is what Claude Code does: it passes a queued message on [as soon as the tool calls finish, within the same turn](https://code.claude.com/docs/en/interactive-mode#when-claude-code-sends-what-you-queued), and sends what is left when the turn ends. Codex adds to [the turn in flight](https://developers.openai.com/codex/app-server) in the same way. There is no earlier point: Anthropic's API wants [each tool's result directly after its call, and text only after the results](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls), and to break off an answer would pay for it and lose it. A fixed delay would only add to the wait.

A message waits for the end of the request when it may not go to the model at work: when that model is on the device, when it sees no pictures and the message has some, or when the person has chosen another model since. Several agents have the same rule in `tree_step`, where the coordinator reads what was said to it before it can end.

Until it goes in, the message stands pale at the end of the conversation, and can be taken back (D215). The proofs say that no message is lost or used twice, that none interrupts unless the person says so, and that none waits while nobody works.

## D206: The parameters stay in reach while the assistant works

The parameters went away while agents worked, and at times came back only when the project was opened again. There were two reasons.

- **The bar.** Its row gave up the button while the assistant worked, and gave up every button while an answer or a problem stood in it. That note stays until somebody dismisses it, or the project is left. Now the button for the parameters stays through both, and that for the conversation through work. The one for the parts did not at first, because the row seemed to have no room for a third on a phone. The owner missed it beside a problem, so it now follows the same rule as the one for the parameters. For that the shortest problem became shorter, and in large text a note shrinks a little before it is cut.
- **The list.** A TypeScript model or an assembly whose file was half written read as one without parameters, so the list was empty and the values the person had set were dropped. Text that cannot be read now says so (`Engine.controls`), and the last list and the values stay, like the last good shape does.

## D215: What can be done to a message is under a long hold on it, and a waiting message can be sent now

A waiting message had a line under it, "Goes in at the next step", with an Edit button. The owner found it clumsy and asked for a Send now button under a long hold instead, and for this to be the rule: unless the case is exceptional, an action on a message belongs in the menu a long hold on it opens. The line is gone. The menu has Send now, Edit and Copy. VoiceOver still says that the message waits, and reads the menu as actions.

What the person sent has the menu too, with Copy. The system lifts the bubble itself. A copy of it, laid out anew for the menu, broke its lines differently, cut off the end and had white bands above and below.

Send now does not end the request, because what was asked before still counts:

- **An answer is being given.** It is broken off and asked for again with the message, along with everything done so far. The words that were already said stay in the conversation. A tool call that was only half written is lost, and the assistant writes it anew.
- **Tools are running.** They finish first, which takes moments, so that no change is half made. The message goes in right after them.
- **The message may not go to the model at work** (D201). The request is stopped, and the message is worked on next, before others that wait.

All that waits goes in together, in the order it was sent. With several agents only the coordinator's answer is broken off and the threads go on. To `tree_step` it is an answer that ended with words still unread, for which it already asks the coordinator again. A message the agents may not have offers no Send now, because it would stop all of them. The proofs say that only the person's word breaks anything off, and that the message then goes in at once.

## D230: The core says where everything in a conversation stands

The owner asked for the grouping of sessions, the messages between sessions and the pictures in the composer to work as in the Claude app, with every layout rule found and followed by design.

The screens were measured, and the measures with the rules behind them are in `core/src/protocol/spacing.rs`. The proofs say that parts of one message are always closer than two messages, that the names of sessions are always nearer to their own message than to any other, and that a row of pictures that goes on is always cut where it shows. Numbers that depend on each other are checked when the core is compiled.

A conversation is one list of parts (`TalkPart`) that one view draws, for the project and for every session. Before, both put their lines together on their own. A question or a new kind of line is a new part, and gets its place from the same rules.

The assistant names a session inside its sentence as `[the lid](#3)`, in words that fit there. The app checks the number before it makes a label of it, because a model can name what is not there. Headings and lists are drawn too, for an answer that says how several sessions stand: the instructions ask for one sentence first, and then Done, Still working and Needs you, with one line for each session. Only that answer has them. The small card over the bar shows the first sentence alone.

**Pictures of a message.** They were counted and not kept. Now the project keeps what the person sent, as it went to the model, in `.agents/sent`: the newest 80, apart from what agents saw, so that neither takes the other's room. They stand over the words in full rows of two or three, and a tap shows one with the system's Quick Look. A message from before this has its count. Nothing more leaves the device than before.

**The way back up.** While the person scrolls up, "Previous message" goes to where the message above begins. It goes on the way down, and is not there at the end, so it never covers what somebody only reads on in. The core decides (`offers_previous`).

It used to flicker together with the way down. The first cause was the system's `defaultScrollAnchor`: it goes to the end again with a change of the page, and the way down appearing is one. So whoever scrolled up was pulled down, which took the way down away again. New words did the same. Now the list follows its end only for whoever is there (`follows_end`, `goes_to_end`), and nobody else. Only a hand on the list takes somebody away from there: the system moves a list by itself when a card comes in the bar below or a page opens over it, and CI fails when a conversation that nobody scrolled does not stand at its end. Both ways also came and went at one line, 160 points from the end, and an answer that grows moves that line. Now the end is left at 160 points and reached at 80 (`has_left_end`). Their animation was on the whole list, so the messages slid too. Now only the buttons are animated. A jump to a message no longer pulls back somebody who has taken hold of the list since. Long words of the person have their height at once, where they were drawn whole and folded a moment later.

**The list is not lazy.** A lazy stack guesses how high its parts are and puts its place right by hundreds of points when they come into sight, which looked like the person turning round. Now every part that is drawn is laid out and nothing is guessed. That takes three seconds for 300 turns, so a conversation begins with its last 40 parts (`first_drawn`), and 40 more come above them each time the list rests less than a screen away (`draws_earlier`). What is in sight stays where it is meanwhile. `talk-long` in CI looks at that with every frame, and `scrolling` counts how often each button comes and goes. The list is put right for them until they are laid out and calm (`growth_is_over`), however long a busy device takes. A fixed time was too short once in CI, and moved what was in sight by a whole batch.

**The app stood still, and why.** Both earlier releases of this could freeze an iPad when a conversation or a thread was opened, and were taken out again. CI opened threads until it happened and wrote down what went round. The list of projects was sliding away. The line that says what the assistant does was in sight, so the bar changed its words, which asked for another layout. The system did that one at another moment of the slide, where the page was 38 points narrower: the words wrapped, the line was out of sight, and the bar changed back. That went on for ever inside one layout, and nothing was drawn. The system's own anchor had hidden it, because it kept the line in sight at every width. Now nothing that is learned from a list's place changes the screen before the layout is over (`AfterLayout`), so every layout ends. `specs/layout` proves that, and shows that the old way does not end. In debug builds `Loops` tells what goes round when something is told 300 times before the app can draw, and CI fails that view.

**Differs from what was there**

- The arc under the person's words stands at their side. It used to begin at the left, under nothing.
- What a session was asked is no longer printed in full at its start. It is a quiet line like all other messages between sessions, and opens in a drawer.
- The line of sessions at a message is the arc and plain words, without the state of the session. The owner asked for this, and for "2 threads" as its count with Threads as the team. With Workers it is "2 sessions". The word follows the team everywhere in a project (`TeamWord`), also in what the assistant says. Over an answer it counts every session the answer rests on, also one that reported earlier when nothing was said, and one that is only named.
- The way to all sessions is one symbol at the top right, with a dot when a session waits for the person. It had words and a row of its own. Undo, redo and the room act on the model, so they are not there while the conversation covers it.
- Steps, pictures and sessions of a message keep one order, with the sessions always at the words.

**Differs from the Claude app**

- The other session is named, and a tap on its name goes there. "Another thread" says less.
- A message that stands alone in the drawer is open at once.
- Pictures change their size by a few points so that a row never looks complete when it is not.

## D231: A question is a card, and a proved rule says who may answer it

The owner asked that sessions can put questions to whoever runs them, that a question can be passed on until a person or an agent answers it, and that the right information goes with it.

**Who gets it.** The one that asks names the kind of question: a preference, a permission, a fact or an approach. A preference or a permission is before the person at once. A fact or an approach goes first to the agent that started the session, which answers it, gives it to a session that knows, or leaves it to the person. `core/src/protocol/question.rs` has the rules, and the proofs say that:

- no agent settles what is the person's to decide, unless the person gave it away or the agent quotes their words;
- every question that nobody answers reaches the person, because agents may pass it on twice at most, and one that rests, waits or is stopped loses it to them;
- the person's answer is taken whoever has the question, and also after it was settled;
- the one that asked gets one answer. After that only the person changes anything.

The app checks a quote against what the person has written to that agent since the question was asked. That shows that they wrote the words, not that they meant them as an answer, so the card says where the answer came from and can be changed.

**Where it stands.** What became of a question is kept once, with the session that asked. The main conversation has a pointer to it, so the two cards never disagree. A question that agents settle among themselves is not put before the person, and is seen in the session.

**It looks like the one in the Claude app**, by the owner's wish and measured from their picture: the name of the session in grey at the size of the question and close above it, 20 from the edge of the card to its words, 12 from the question to the answer, the tick and the arrow in one line, and 8 further down when it was chosen. Questions that were answered before the time was kept have no such line.

**The main assistant asks too**, also when it works alone, which is the usual case. The tree of agents is unchanged: for it, the assistant ends its turn as with any answer.

**No small model decides.** The app's own on-device model was measured on 76 questions written for this, half of them the person's to answer. It chose rightly for 42 and sent 27 of the person's 38 to an agent. One trained on that set chose rightly for 83 in 100 and still sent one in five of the person's to an agent. The words of a question do not say who knows the answer, and the one that asks can say what it is about for nothing. The set is small and has one author, so it speaks against this use and not against the model.

**Not built**

- No time limit and no answer taken by default. Silence is not a yes.
- No list of several questions on one card. One at a time is easier to answer by voice and on a phone.
- Workers do not ask. They put the question into their report, and the session that started them answers or asks it.

## D232: The person's own words are passed on, not retold

The owner asked for "Forwarded from project chat" as in the Claude app, for the assistant and on the screen.

An agent that gives work to another one can pass on the person's newest messages there: `forward` in `start_agent` and `message_agent`, with how many. It names no words. The app copies the message with its pictures, so a model can neither change what the person said nor write in their name. A message that the other one has already is not sent twice. A thread's own message moved to another thread keeps where it was written first.

In the other conversation it stands as the person's bubble. Under it an arc and "Forwarded from project chat", or the name of the thread, say where they wrote it, and a tap goes there. What the agent added is the quiet line below it (D230).

The pictures go along from the files the project keeps (D230). When they are gone, the agent is told that there were some. What was said to a model on this device is never passed on.

## D235: An answer is read as Markdown by the system, and the core shares out the width of a table

The owner sent a picture of a table that stood in an answer as bars and dashes, and asked for proper formatting of tables and other common elements.

Answers were read line by line with our own patterns, which knew headings and flat lists. Now Foundation reads them, which knows all of Markdown with tables and words that are struck out, and `SaidGroup` puts its blocks into bubbles. Ours are only the boxes to tick, which Foundation does not know, and a line of bold words as a heading, because most models write headings so.

`core/src/protocol/table.rs` says how wide each column is. The proofs say that a table fits whenever its longest words do, that no room is wasted while a line is still broken, that what fits is not broken, and that a narrow column stays whole beside a wide one. When not even the longest words fit, which takes many columns or large text, the table is moved with a finger, and each of its columns can be seen whole on the narrowest phone.

While an answer comes in, what would look broken waits for its other half: the first line of a table, a line of signs, half a link. Bold words and code are closed as they grow.

The same view draws the messages between sessions in their drawer.

**Not built**

- No colours in code. Rev0 shows no code of models, so what comes is rare and short.
- No pictures from an address in an answer. That would fetch something the person did not ask for.
- The instructions still ask for one or two sentences and no lists. This is for the answers that need more.

## D239: One mark and one line for everything a session can be or do

The owner asked for the state of the most unresolved task beside a thread's name instead of a speech bubble, for the full names of threads that are started, for one line about the messages between threads, and for no tool calls in the main conversation. They also asked for a page of threads between the model and a thread. D249 took it out of the way back.

**Three tables in the core.** `core/src/protocol/sessions.rs` says which mark a session has, under which heading it is listed, and in which form something that passed is told. The proofs say that a question to the person is never hidden, that nothing looks done while a task is left, that one more open task never makes a session look more settled, and that a start is always named.

**A session has one mark.** The header, the page and every list show the same one. A session that rests while a task of its list is open is not done, whatever it says. Only what the person or its starter resolved stands above its tasks.

**Messages are gathered.** Several in one answer are "3 messages from 2 threads, sent to Lid", and since D247 only "2 threads" in the main conversation. They went out on an arc before, where they looked like threads that were started.

**The main conversation shows sessions and no work.** With sessions, "Worked for 8s, 1 step" between its messages said nothing that the person could use. The steps are under a long hold on the answer (D215), each as a sentence. A saved memory is also on the page of sessions, and a change to the model is seen in the model. An assistant that works alone keeps the line, because nothing else would say what it did.

**No turn ends blank.** The assistant started four threads and rested without a word, and the person saw their own request with "4 threads" under it, also when the model was finished. The prompt asks for words now, but a model can forget. So the core counts what the person was not told (`closing.rs`): a request, a deed without words, and the last report of all. When the turn ends, or the assistant rests for threads, the model is asked once. If it stays silent the app says it from its own notes: "I started Lid and Clasp." The proofs say that no turn ends with something untold and that the model is asked once only. A report that comes while other threads are still at work may go without words, because more will follow. The same rule holds for the assistant alone, with Workers and with Threads, and for what a thread or a worker reports. An answer that is word for word the one just above it is not said again; its work joins that one's.

**Started threads stand over the answer.** It tells what they are for, so they come first, as in the Claude app. They keep that place while the answer is still to come.

**Names on one arc stand 4 points apart** (29 Dec 2026), where it was 8. The owner found the rows too loose. Each is 24 points high for the finger, which is the least that WCAG 2.2 asks for and below the 28 that was kept before. Closer than that, a tap would often open the name beside.

**A message that does not arrive says so.** The assistant wrote to a thread by a number that no longer led anywhere, and the screen said "Wrote to the one that started it". A finished thread by now keeps its old numbers and goes on when it is written to. Now a title is understood too, the assistant is told whom it can write to so that it sends the words again, and the person reads "1 message did not arrive" unless they did arrive on the next try.

## D250: A long hold on a thread shows its conversation before anybody goes there

The owner asked for sensible options under a long hold on the list of threads, and for a preview of the conversation, to decide where to go. A row has one line, and "Paused" under four names does not say which of them to open.

The preview is the conversation itself (`SessionTalk`), at its end, so nothing in it can differ from the page. A thread that is at work goes on in it. It does not count as seen: the dot stays until the thread is opened or marked as seen, because a glance at the last messages is not reading them.

Below it stands what the menu of an open thread offers, from one list (`SessionActions`), so that the two cannot drift apart. What does not fit how the thread stands is left out: only one at work can be stopped, and only one that rests can be resolved.

This is the system's menu, where a project has a card of our own (D186). That card exists because its picture flies on to the viewer, and a conversation has no such way. The system does not say when somebody taps its preview, so "Open" is the first thing in the menu.

## D246: The name of a session in an answer is teal, with a speech bubble

The owner asked for it, after the Claude app. The label was grey in black words, so it looked like emphasis more than like something to open. It had no speech bubble because a picture among words is no part of their link (D230). Now the bubble is drawn over spaces that belong to the link, so a tap on it opens the session too.

The label has the teal of the person's bubble, and its words a darker one, or a lighter one on dark. The core checks when it is compiled that they can be read (`LINK` in `core/src/protocol/style.rs`). The names on an arc over an answer stay plain, as the owner asked before.

For consistency the session that asks a question has the same label on the card, and a link to somewhere else has the same teal with a line under it. The ticks of the task list stay blue (D208).

## D247: Where sessions share the work, the app adds signs to the conversation and no sentences

The owner saw "Sent 4 messages to 4 threads" under an answer that had just said the same, and asked for "4 threads", and for no such prose of the app's own anywhere at the top level: only small buttons and signs.

**One rule in the core.** `line_form` in `core/src/protocol/sessions.rs` says for each line of the app's own whether it has words, is a sign, or is not there. The proofs say that in the project's conversation no line has words once sessions share the work, and that what goes on and what passed are never left out. `TalkPart.line` has no default, so a new kind of part does not build until somebody has said which line it is, and `scripts/lint.sh` refuses such a line outside the conversation.

**What changed**

- The line of messages has the name of the session, or how many there are. One that did not arrive keeps its sign of warning, and when it went to nobody the messages are counted, "2 messages", so that the sign does not stand at the name of a session that got its own. Which way each message went is in the drawer, and VoiceOver still hears the whole sentence.
- That line hangs on an arc under the answer (29 Dec 2026), because the owner wants it to be the other way round of the arc over an answer: what it rests on comes in from above, what it sent goes out below. This takes back a part of D239. Threads that were started cannot be mistaken for it, because they stand over the answer. Where something came in, or no message stands right above, it stays a line.
- The line of what goes on is the wheel and the time.
- "The assistant was still at work here when you left…" did not fit into the bar and was cut off. It is "Paused", with a button beside it, and a tap shows the sentence (D545).

**In a session the sender is named by what it is.** "From Land Rover" read as if the project had written. The owner asked for "From coordinator (Land Rover)" when the parent sends the message. That is the project's own assistant. A thread that started a worker is still named by its title, which already says who it is, and so is what a session sends back: "Sent to Land Rover".

**What stays**

- Words in a bubble are somebody's, also when the app has to close a turn that would end blank (D239).
- A real problem is said in words, because the person has to do something about it.
- "Forwarded from" under the person's own message, which the owner asked for (D232).
- A session, and an assistant that works alone, keep their lines in words: nothing else there says what was done.

## D251: There is one composer, and a thread has the same

The owner sent a project's composer beside that of a thread, and asked for the more detailed one everywhere, with a hint that fits each place. The thread had a card of its own with a plus and Send, so every addition to the real one was missing there: the microphone, the camera and files, the model and the kernel.

A thread is now a recipient of the one view, `AgentBar`. The draft, Stop, the hint and problems are those of the thread.

- **The model in a thread is that thread's.** It starts as what the one that started it named, or what the project gives to new threads, and the thread keeps it (D819). What the person picks comes before both, from the thread's next turn on. "As in the project" takes it back. Models on this device and companies that were not allowed are not offered, because a thread cannot use them.
- **The kernel is the same choice as everywhere**, for new models.
- **The microphone** writes for one card at a time. When the page is left, what was said waits in that thread's draft.
- **On a phone on its side** the title of the thread makes way while the keyboard is up. There is room for it or for the open card, and not for both (`TITLED`).
- **No spoken conversation in a thread.** It is with the project's assistant, and in a thread the button would talk to somebody else than the page shows. Send has its place.

The owner also asked for the height that the thread's card had, 52 points, for the bar at rest, and for the buttons at its left to match. The box to write in gets narrower by that, which is meant. The corners are the same at rest and open now, because half of 52 is the radius of the card.

## D545: An error opens the chat, where one card says what to do, and work that stands still can always be resumed

The owner sent a project whose threads had run out of credit. The conversation said "Not enough Tau credit." and there was nothing to press. They asked for a button that resumes, for a tap on an error in the composer to open the chat and never a modal, and for the remedy to be in a prominent place there.

**Why there was nothing to press.** The buttons lived in the note over the bar. Dismissing that note, or beginning to dictate or to talk, forgot the request as well, while the threads stood still for good. A request that failed was also forgotten when the app was closed.

**What there is now**

- **One card over the bar of the conversation** (`RemedyCard`), and of a thread on a phone, with the whole sentence and up to two buttons. The filled one clears the way: Add credit, Sign in, another model, or Fix it for a model that does not build. Resume stands beside it, because only the person knows what they have done elsewhere. How the card sees that credit has come in is D581. Once the way is clear Resume is the filled one. It stays in reach while the keyboard is up.
- **A tap on an error opens the conversation.** Over the model the note has Resume when that is all it takes, and otherwise an arrow to the chat. A page without a conversation shows the card at once. The alert "What went wrong" is gone. The page to buy credit opens only from the button Add credit.
- **The cross over the model puts the note away and nothing else.** The card stays in the conversation. While threads stand still it has no cross there, because nothing else would say so.
- **A failure outlives the app.** If the last thing in the conversation is that a request failed, it can still be resumed when the project is opened again, with its pictures. It is then only in the conversation, because it is no news.

`remedy` in `core/src/protocol/remedy.rs` picks the buttons. The proofs say that work that can go on always has Resume, that what is in the way comes first until it is cleared, that whatever has no Resume can be put away, and that the buttons are in sight or one tap away.

**What stays.** Resuming costs credit, so only a tap does it, also after credit was added (D172). The question whether requests may go to an outside company still covers the screen, because all of it has to be read. A request that the assistant declined is not offered again. On a phone on its side the card gives way to the keyboard.

## D582: In a wide window the composer's tools stand in the row at rest, and whoever has the keyboard always has them

The owner sent the projects page of an iPad. The field had the focus, the system's own bar for it was there, and the composer still looked as if nobody had touched it. The plus menu, the assistant's model and the design were out of reach.

**Why that could happen.** The tools stood only in the open card, and only SwiftUI's `@FocusState` opened it. When the system and SwiftUI disagreed about the focus, nothing else led to them. CI shows the same state: a field that takes the keyboard through UIKit leaves `@FocusState` false for good, and the old card stayed closed (`composer-tapped`). What did it on that iPad was not found, and the rule does not depend on it.

**What there is now.** `composer_form` in `core/src/protocol/composer.rs` decides, from the room and not from the device:

- **In a window of 660 points or more** the plus menu is in the row at rest. The names of the model and of the design stand there too where the hint keeps its room, and otherwise the model is in the menu. The row stays 52 points high, so it covers no more of the model than before.
- **A list opened from the row at rest leaves it at rest.** It opens at its button and brings no keyboard.
- **In a window of any width** the card is open as soon as either SwiftUI or the field itself (`WritingWatch`) says that words are being written.
- **On a phone** the row at rest is as quiet as before.
- In the narrowest column beside a panel, the microphone gives its place to the menu, which then has "Talk". Where the whole hint has no room, it is one word.
- **An answer or a problem in the row** has the menu before it where there is room. In a narrow column it has the row to itself until it is put away.

Proved: a wide window with a composer always has every tool, whatever is said about the focus; whoever writes has them in any window; a list never moves the row that it was opened from; the hint keeps its room; more room never takes a tool away. A paused project and a spoken conversation have the card to themselves, as before.

## D583: A tap outside the composer puts it back to rest

The owner asked that a click outside the open composer returns it to its row at rest. Until then only a pull downwards, sending, or something else that took the focus did that. A tap on the model or on an empty place did nothing.

- **A tap anywhere but on the card** puts the keyboard away. The draft stays. `composer_left` in `core/src/protocol/composer.rs` decides, and `PressWatch` tells it of every tap in the window while words are being written.
- **What was tapped gets the tap too.** A button, a project or a part of the model needs no second one.
- **A tap on a menu of the card** is not outside, though it lies beyond the card's edges. The keyboard is in a window of its own and is never asked.
- **A drag is no tap**, so the model can be turned while a request about it is being written.
- **Pictures that wait to be sent** keep the card open, because the row at rest has no place for them. The keyboard goes.

Proved for every size of card, place of the press and state of the composer: a press outside gives back the very row that was there before, whichever of the app and the system said that somebody writes; one in the card or on a menu changes nothing; no press opens the card. That the system tells of each tap is not proved. The view `composer-left` checks what follows once it has, and the tour of the Mac clicks for real.

## D1100: The words of an answer fade in along their lines, and nothing stands under a bubble that is being written

The owner asked for text that streams in smoothly, in every session alike, with a soft edge, a bubble that grows in harmony with it, no thinking line below it, and proofs of all that.

**What made it jump.** The assistant's words were put on the screen a few letters at a time, thirty times a second. Each time the whole answer was read and set again, so the last word moved to the next line in the middle of itself, the bubble grew by a whole line at once, and the list was sent after it up to 50 ms later. The wheel and the card of tasks stood below and were pushed down. At the end the answer was replaced by another view, the message. A session's answer did not stream at all: it came in one piece.

**What there is now.**

- **One writer for all.** `Pen` belongs to a conversation, the project's own or a session's, and `Writer` to one answer. It has the number that the message gets, so the answer and the message are one view and the end moves nothing.
- **Words are set once.** Whatever whole words have arrived are laid out where they stay, at most about twelve times a second, and lie under a mask. With every picture only the edge of the mask and the size of the bubble change, never the words.
- **The core says how far.** `protocol/pour.rs` moves a soft edge along the lines, faster when much waits. The bubble goes ahead of it: a line has its room before its first word is seen. The next bubble of an answer opens only when every word of the one above is there in full, so not even an empty one stands below. The list goes along with its end in the same layout.
- **Nothing stands below.** While words come (`is_written`) the line that says what goes on and what passed between sessions are gone, and the card of tasks stands above. The line is back when the assistant works without writing: before the first word, at a tool, and when no word has come for a while. What the person sent meanwhile stays below, because it is theirs.
- **With Reduce Motion** whole pieces appear without the moving edge.

**Proved** with Kani for every state (`core/proofs/src/pour.rs`, `rows.rs`): the edge never goes back and never passes what has arrived; no word is seen outside its bubble; the bubble goes towards the size it needs and never past it; what one picture can change is limited, however late the picture is; everything that came is seen in the end; nothing of the app's own is under a bubble that is being written; and the end of an answer keeps the order. In Lean (`specs/stream`): a word never gets weaker again, and the height follows the edge evenly. The views `streaming` and `threads-streaming` measure the same on the screen in CI.

**What this leaves.** A table can still make its columns wider when a longer row arrives.
