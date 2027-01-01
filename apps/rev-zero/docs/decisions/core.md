# Decisions: one core

## D300: Every decision is made in the core, and a search refuses one made elsewhere

The owner asked for one core with everything that is decided, proved by machine, and for each platform a small interface that shows its facts and passes on what the person does. So a new rule goes into `core/src/protocol/` with its proofs, whatever screen needs it.

`scripts/lint.sh` holds to this what a search can:

- **No new Swift file of decisions.** A file that imports neither an interface framework nor a service of the system draws nothing and carries nothing out, so all it can do is decide. Those that were there before are in `scripts/logic.txt`. The list only gets shorter: CI compares it with the commit before.
- **No rule without a proof.** Its proofs are in a file of the same name, or its first lines name the place.
- **No new file of the core that no proof reads** (D428). It is read by `core/proofs`, or its first lines say “Nothing here decides” and why. Those from before are in `core/proofs/unproved.txt`, which only gets shorter.

A search cannot see a decision inside a view. Whoever reads a change looks for that: an `if` over the state of the work, rather than over what is drawn, belongs in the core.

What a shell keeps: views, input, and what carries out an effect, such as the network, the disk, keys, sound and the graphics processor. It reports what came of it and draws no conclusion.

## D301: The core compiles for every system in every change

A Mac, Android and Windows, without Replicad, which needs a script engine for each. It is a check of a few minutes on Linux, so a call that only one system has is found on the day it is written. Two are needed and stand alone in `core/src/git/disk.rs`.

## D302: Everything a person can do is in one list, and every door leads to it

`Act` in `core/src/protocol/action.rs` has each thing a person can do, with its name, its menu, its key and how it stands now: offered, off with a reason, or not there. The menu bar and its keys on a Mac and an iPad are drawn from it, and a button, a tooltip or a spoken word for the same thing asks it too. Before, each screen decided for itself when its button was off, and none could say why.

Proved for every state: a key does one thing and never one of the system's; what is offered can be done; a reason that is given is true; only the device decides whether something is there at all, so a menu keeps its shape; and work can always be stopped and the room always left.

## D303: How a thing opens goes by the room there is, and choices open at their button

`opens_as` in `core/src/protocol/opens.rs`. The owner tried the iPad app on a Mac, where the plus button opened a sheet in the middle of the window. Things to do are the system's menu, a short choice is a card at its button, and a list with pages is one too wherever a panel would stand beside the model. A place of its own, such as the settings, has a window where the system keeps windows for that. Proved: no choice takes the screen of a wide window, a card is never put where it does not fit, and a window that grows never turns a card into a sheet.

## D304: The core reads what Tau's books say

`books.rs` reads the answers about usage, credit and what is for sale, and says what is left and how an amount is written. The app sends the question and draws the answer. Amounts stay in Tau's own unit, ten thousand to a credit, so nothing is rounded before it is shown. The words of a refusal, and which words of a tool's input are read for one, are beside the lists they belong to in `refusal.rs`. Proved: whoever owes something is not told of credit to spend, a little is never written as nothing, and what is written is off by half a credit at most.

A project's use is read in `token_use.rs`: it adds up the pages of Tau's record by kind of token and by agent, counts a helper for the session it helped, and ranks the sessions. On 6,000 made-up records it gave the same as the Swift code before it.

## D305: The core writes each request and reads each reply

The app composes every request in one form, Anthropic's. `seal_request` puts the conversation right (D242), writes it the way the model's supplier takes it, and says where it goes and with what headers. Nothing else in the core can make a request, so none skips the rules. `ReplyReader` takes the lines that arrive and gives back new words and, at the end, one reply in the one form. The app holds the connection and nothing more, so an app for another system needs only that.

Proved in `wire.rs`: a stream that broke off is never a whole reply, only a finished answer runs its calls, two calls are never put together, and a thought is never shown. What Swift did before was compared with this on 24,000 made-up conversations and streams, and nothing differed.

## D306: The core has the words for a model's names and values

`names.rs` turns a name in a model's text into words, says what a step or an argument is called, and reads and writes the literals that a control changes. The symbol beside a step stays in the app, because it is a name in Apple's library. Compared with the Swift code before it on 20,000 made-up texts, one thing differs: a tiny negative number is written as 0 and not as -0.

## D307: The core keeps what was said aloud

`TalkedWords` takes the pieces of a conversation by voice and says what is being said now, what the person's newest words are, and what of it all becomes the request. The app holds the sound and the connection. Proved in `said.rs`: no word is lost or written down as somebody else's, and an empty piece never cuts in two what the other one says. On 20,000 made-up conversations it gave the same as the Swift code before it.

## D308: The core tells an agent who does what

`role_brief` writes it from the topology, which also decides which tools each role has. It gave the same words as the Swift code before it for every role in 960 topologies, the three that ship among them.

## D309: The core says what an answer rests on, and tells of work that ended without a word

`traffic` sorts what passed between sessions into what an answer rests on, what it started and what is summed up. `work_in_words` is what the app itself says when a turn ends without words. Both gave the same as the Swift code before them for 30,000 made-up teams, apart from a session's name that is written with separate accents in one place and joined ones in the other: it no longer counts as the same name.

## D420: The core reads a question that an agent puts, and what its answer has to quote

`read_asking` takes the tool's input apart or says what is wrong with it, and `holds_quote` says whether the person wrote what an agent quotes in their name. `question_step` keeps the proved rule of who may answer. Both gave the same as the Swift code before them for 20,000 made-up questions and quotes.

## D421: Where a session stands is proved

`thread_state` and `session_stands` say from a session's seat, its outcome and its question whether it waits for the person, works, rests or is resolved. The proofs hold that it waits for the person exactly when it asked them and nobody else has the question, and that its mark never says something else than its words. All 256 cases gave the same as the Swift code before them.

## D428: What a project has used is proved, and so is what comes next

The first pieces moved from Swift were compared with it on thousands of made-up inputs. That shows that nothing changed, and not that it was right. So the rules in them move into `core/src/protocol/` one after another, and what stays around them only reads and writes.

Usage is the first (`usage.rs`). Proved: a line of the books adds exactly the numbers Tau knows, and is told apart as unknown when it was charged and one is missing. Use goes to the main conversation or to a session that leads, never to a helper, also when a damaged file has helpers in a circle (three agents; each more repeats the step). Each session has a row or is among the others, once and never both (eight sessions, the same). Two sums that could have begun again at nothing now stop at the largest number.

Speech is the second (`said.rs`). Proved: what the person says is always kept and never in a line of the voice, the newest words begin after the last whole line that they answered (six lines, each more repeats the step), and a caption has the words of one speaker, for any times.

What an answer rests on is the third (`stands_over` in `sessions.rs`). Proved: over an answer stands each session once, every one that something came in from does, and none that the answer itself started (four that it tells of, each more repeats the step). “Both” and “All of them” have finished only when they have. How a title is found in its words is still to be proved, so `traffic.rs` stays on the list.

Reading and writing words with marks is the fourth (`literals.rs`). Proved: words that are written between quotes in a model read back as they were, and no quote in them ends them early (four letters, each more repeats the step). A link to a session leads to the number it says, or nowhere when that is too large.

What an agent may ask is the fifth (`asked_flaw` and `choice_place` in `question.rs`). Proved: a question that is put to somebody has words, and no choices or two to four that differ, one of them advised at most. The advised one comes first, none is lost, and the others keep their order.

Replies are the sixth (`piece_place` and `block_keeps` in `wire.rs`). Proved: a piece of a call goes on only with the newest call of its own index, two calls with an id each are never put together (four calls, each more repeats the step), a call always goes back with the conversation, and an empty text never does.

What a sealed answer keeps is the seventh (`replay_ends` and `replay_needs_mark` in `replay.rs`). Proved: an answer never ends in a thought and loses nothing else (six blocks, each more repeats the step), and in the turn that goes on, exactly the first call of an answer needs Google's mark.

The words of a name are the eighth (`name_letters` in `literals.rs`). Proved: every letter is said once and in its order, and a space stands exactly where a mark was or a capital follows a letter with a case (six letters, each more repeats the step). Which letters are capitals is left to Rust's own tables.

Whom an agent is told of is the ninth (`briefs.rs`). Proved: the coordinator, itself and all that they can start, directly or through others, and nobody else, for four roles that start each other in any way.

Tau's books are the tenth (`books.rs`). Proved: a balance is told only as it was read, and not at all while a debt stands there that cannot be read. Before, such a debt counted as nothing owed.

What passed between sessions is now proved to the end (`session_meant`, `work_told` and `stands_alone` in `sessions.rs`), so `traffic.rs` is off the list. Proved: a number means the session that has it now, before one that had it once (four sessions, each more repeats the step), every start and every report is told in exactly one sentence, and one that was started is never told of as one that was written to. That last one was wrong when a session had changed its number.

Reading a reply and a question is proved to the end (`wire.rs` and `question.rs`), so `reply.rs` and `asking.rs` are off the list. Proved: an answer that was cut off or taken away stays that, also when "done" follows, so its calls never run (before, the last word counted), a call runs only with a whole input, no call or thought is left out of what goes back to OpenAI, missing credit is always named, a question of an unknown kind goes to the person, and an agent never answers for them without words of theirs. Assumed, not proved: that `serde_json` reads JSON as it is, and that Unicode's small letters are right.

So are writing a request and naming what a model holds: `wire.rs` and `names.rs` are off the list. Proved: each supplier gets the limit of an answer under a name of its own form, only Google is asked to mark its thoughts, and the places of copies are counted from three on. The spelling of each form's members is read from the supplier's documents and not proved.

Putting a conversation right and the printing check are off the list too (`sealing.rs`, `printing.rs`). Proved: a thought goes back out of its place only to a supplier whose thoughts are tied to nothing, a supplier that nobody knows is treated as the strictest, only a face that looks down needs holding, a ledge is no bridge, and a body lies on its lowest point. Not proved: the geometry that measures the mesh. With this, every rule that moved from Swift so far has a proof.

## D429: What sessions know and say of each other is decided in the core

`protocol/roster.rs` has four rules that were spread over the views' own files, and each is proved for every input it can have.

- **Where a session is listed**: in exactly one place, under the one that started it, or in the main conversation when that one is gone.
- **Who may write to whom**: never to itself, a worker only to those it started, and to one that has finished only when it may start it again.
- **What goes on in the person's name**: only what they wrote themselves, never what was said to a model on this device, and one to five messages at once.
- **The line about a session**: it agrees with the mark beside it. One that failed, stopped or waits for the person never reads as done.

The app keeps the words for each case. The path to a session and the texts that agents read are still in Swift.

## D430: What the agents of a project are called, and what it is doing, is decided in the core

Both were views' own files. `says_threads` and `doing` in `protocol/sessions.rs` are proved: the word follows the person's choice, and a project where nobody works never looks busy. The words are in `traffic.rs`, beside those for what sessions passed on, so no platform writes its own.

The same holds for how a session stands. `may_decide` and `tells_tasks` in `protocol/roster.rs` are proved: a question that the person gives away reaches a thread that can answer it, never the one that asked, and a count of tasks never hides what a session wants of the person. The words for each mark and each line, and a question as agents read it, are in `standing.rs`.

## D431: What one agent reads of the others is put together in the core

`telling.rs` writes the list of sessions, a conversation as another agent reads it, and what the person said since a question was asked. The rules are in `protocol/roster.rs` and proved: words said to a model on this device are read by nobody else, an agent gets at least one message where there is one and never more than twenty, the sessions that are named are those that changed last (four sessions, each more repeats the step), and what was heard stays within twenty messages. What is left out is always counted.

## D432: Passing on words, pulling a joint and showing parts alone are decided in the core

Four small files of the app that decided something are gone, and `Forwarding.swift` only gathers what a conversation holds.

- **Passing on** (`protocol/forward.rs`): the newest five at most, nothing twice, and the newest always reaches the one it is meant for.
- **A hand on a joint** (`protocol/grasp.rs`): the joint never leaves its limits, goes the way it is pulled, and stays where it is when the finger says nothing. The geometry is in `grasp.rs` and is not proved. It now counts in 64 bits. In 32 bits, one pull in 500 went to another place, most often with a joint that moves a part by a few millimetres.
- **Parts alone** (`protocol/excerpt.rs`): only what was chosen, and only where something else is left out. A part that stood alone with all its copies keeps every new copy.
- **What is measured** (`measure.rs`): a wait counts only when it is one, and a new time takes the place of the oldest.

The words around a message that is passed on, or that comes while an agent works, are in `forwarding.rs`, so no platform writes its own.

## D433: When a device's signatures count is decided in the core

`protocol/signatures.rs` is proved for every input. A device that was removed from the account's list joins again only with new keys. A change to GitHub is signed only where GitHub has the key and knows the address in it. Someone who comes back from GitHub without allowing the mark is not asked beside a project again, until the mark was on. A kept key goes on only for the same person on the same place of the list.

`github_answer` in `protocol/github.rs` says what an answer of GitHub is worth: its content is read only when it is whole, and only when its size is known and under 64 MB. The words for what stands in the way of a link are in `signatures.rs`, in the core.

`SigningDevices.swift`, `GitHubKeys.swift` and `GitHubVersion.swift` stay on `scripts/logic.txt`. They still speak to the network and the keychain, which the check does not see.

## D434: The core reads the Markdown of an answer

`said_bubbles` in `bubbles.rs` splits an answer into bubbles with headings, lists, tables, quotes and code, with the crate `pulldown-cmark`. Foundation did it before, and no other platform has Foundation. The app only turns the core's words into the system's. The same file says an answer aloud, finds the words for a small card, and hides what is only half there while an answer is being given.

`protocol/bubbles.rs` is proved: only lines across at the edges of a bubble are left out (four blocks, each more repeats the step), a heading in a list or a quote begins no bubble, a numbered item keeps its number, and no sign for bold words or code waits for its partner, and an address ends before the mark that ends its sentence (four letters, each more repeats the step). `addresses.rs` finds addresses without a sign of their own, as GitHub does. Not proved: that the crate reads Markdown as it is meant.

Two faults are gone. A heading in a quote is bold, as one in a list was. A `•` in code stays what it is.

## D435: What stands in a conversation, and in which order, is decided in the core

`protocol/rows.rs` lists the parts of a message from the top, those of the answer that is being given, and what hangs on an arc under a message. `talk_rows.rs` does that for a whole conversation. The app only fills each place with its content. So a conversation reads the same on every platform.

It is proved for every input: everything a message has is shown exactly once, words are missing only where the card of a question shows them, the names of sessions stand at the words, sessions that were just started do not move when the answer comes, and what came in never hangs as if it had been sent. The rules before gave the same parts in all 896 cases, and the same rows for 200,000 made-up conversations.

Who said something and which session goes on with work of the same title (`last_alike`, proved) are in the core too, with the words for it.

Which answer rests on what came in before it (`heard_by`), and which message tells of a session from before that was written down (`told_at`), are there as well and proved for four messages, each more repeats the step.

## D436: Which instructions the assistant works with, and what a small model gets, are decided in the core

`protocol/pack.rs` says which content pack counts and which takes the place of another. The version in use only rises, a look for a newer one follows within the hour, also after the clock was set back, and a pause holds only on staging and ends by itself. Of several profiles for a model, the one with the longest beginning of its name counts (`longest_fit`, proved for four, each more repeats the step). Until now a clock that was set back stopped the app from looking for a newer pack.

`cut_parts` in `protocol/context.rs` says what a request to a model on the device holds at each level. It is proved to be what was counted when the level was chosen.

## D437: How sessions stand below each other is decided in the core

`protocol/lineage.rs` says which session stands inside which and under which heading it is found. It is proved for four sessions, however they stand to each other, each more repeats the step. Records that go round in a circle end too; the app would have called itself without end.

One fault is gone. A session with one part that failed and another that was still at work stood under "Done", because only its most unresolved part was looked at. Now every part counts that goes on or waits for the person, however deep it is.

## D438: The core says who answers for a model, and has no way out for one on the device

`answerer` in `protocol/answering.rs` reads it from the model's id, and the app asks only that. Proved for ids of up to 14 letters, two more than Apple's has: Tau is asked for a model exactly when its id does not begin with `device-`. Before, three places of the app each knew a piece of this, and what kept a conversation on the device was the order they were asked in. `seal_request` now gives no request for such a model, so a mistake in the app ends in an error on the screen and sends nothing.

`renews_sign_in` says when a refused request is sent again with a new token: once, and only for an ended sign-in. The app had this rule in four places.

`protocol/arranging.rs` says which projects a list shows and in what order. Proved for every project: none is missing from both "Single models" and "Assemblies", none is both among the pinned and the recent ones, and pinned ones come first. How names are sorted in a language stays the system's to say.

The sides an agent can ask a picture from are in the core too: `side_of` in `protocol/aim.rs` has where each looks from and what it cuts open, and `sights.rs` has its name and its words. Proved: each is a place that there is, and one that cuts the model open sees its cut. The app keeps the names and does the geometry of drawing.

## D439: The core says what a failed request means, and what a model reads of a conversation

The app only names the fault it met (`AnswerFault`). `protocol/failing.rs` says the rest: whether another model may do better, whether one on the device could answer, whether the connection broke, and for an agent among several whether the request is sent again or everybody waits. Before, the conversation and the team each read the errors in their own way.

Proved for every fault and every status: a request that was refused as wrong is not sent again as it is, a fault of one model stops no other agent, everybody waits only for a reason that holds, and work that was stopped is nobody's fault.

`protocol/recounting.rs` says which earlier entries go with a request: the newest 20, beginning with the person and ending with an answer. Proved for five entries: nothing said to a model on the device goes to Tau, no more is told than allowed, and an answered request is not left out while there is room. It also has the pace at which an answer comes on the screen, proved for every length.

`protocol/sharing.rs` says who takes a request: the assistant alone or the project's agents. Proved: a request that must stay on the device reaches no agent, and those at work are stopped then. How an answer ended is read in one place too, `answer_ending`; the conversation and the team each compared the supplier's words before.

That the app names a fault rightly is not proved. The one place that does is `answerFault` in `Gateway.swift`.

## D441: What a tool counts as is in one list with what it needs

`tool_does` in `protocol/tooling.rs` says for every tool whether it acts, only looks, or rests, which decides when the person still has to be told something. The app had this in two lists of its own. Proved: it agrees with `tool_needs`, so a tool that may change something never counts as looking, and one call that acts is not hidden by those beside it.

The same file says which tools a small model on the device is given, and how a request ended. Proved: such a model never writes over a model that it cannot read as a whole, and only what the person broke off counts as stopped by them.

## D442: What the app does beside the tree of agents is the core's to say as well

The tree of agents says who works. `protocol/teamwork.rs` has what the app decided from that by itself: whether the person is shown a turn of the coordinator that they did not ask for, whose model is asked for the missing words, what an open question ends, which thread may leave its seat to another agent, and when a model that did not answer is asked again. Proved: a report of real work is always shown to the person and nothing they have seen is shown again, what arrives is never passed over for a question, and no agent at work or waiting for an answer loses its seat.

## D443: When an agent counts as having seen the model is proved step by step

An edit that was prepared from an older model is refused. Which model an agent has seen was counted in the app, in four places. `protocol/knowing.rs` counts it now. Proved for work of any length: whatever the others change, an agent that counts as having seen the newest model has been shown all of it, and one that works alone goes on from its own change without reading the model again.

The same file says how much still holds of the size that an agent promised, whether sliders are tried before a turn ends, and what the person reads of a check that the app made by itself. Nothing that is wrong is left out there. Not proved: that a report shows the agent what it says it shows.

## D444: What is left of a request that came to rest is proved

`protocol/resting.rs` says whether a request without an answer is kept to go on with, whether another model may take it, how a misread command is taken back, and what the bar calls the trouble. Proved: a request that failed or stands still is never lost, and always shows a button that lets it go on. What the model would not do is not offered again. No other model steps in once something was said or changed, or against the person's choice. Taking back a misread command undoes that command alone.

## D445: One list says whose a file of a project is

The store, the versions and the assistant each had their own list of the files that are the app's. `protocol/owning.rs` has the only one now. Proved: whatever the assistant may write is read back and goes to every device, and nothing hidden is read as a part of the model. The lists did differ in one thing: what the Finder leaves in a folder (`.DS_Store`) went to the model as one of its files. It no longer does.

What a model is written in is asked of the core too (`start_kind`), and not told from its name in the app.

The proof that a branch on GitHub never goes back wrote out for itself what the app does after it has sent something. That is a rule of the core now (`after_sending`), and the proof reads it.

## D446: The question before projects are deleted is proved to be true

`protocol/belonging.rs` says whose a project is, which cloud it goes to, and what becomes of it when it is deleted. Proved: nothing made under one account is sent to another or deleted there, and whenever something cannot be undone for one of the projects, the question says so. It did not before: of two projects, one that stays in the cloud and one that is only on this device, the person read that everything stays there. What is told comes from the same rule as what is done.

## D447: Where the app goes is the core's to say

`protocol/routing.rs` says what is on the screen after the person or the assistant went to a view, and what the button of a panel does. Proved: whatever was open before, what was asked for is what is seen, only one sheet lies over the model at a time, and the assistant reads the true reason when there is no way there. A view that cannot be shown leaves the screen as it was. Before, it still closed the settings or an open session.

Which projects of the cloud the list shows beside those on the device is in `protocol/listing.rs` with the rest of the list. Proved: one that was deleted here does not come back, and none is shown twice.

## D448: One set of sizes for a finger and a mouse

The plan was a second, smaller set for the mouse. The owner then found the Mac's words too small and asked for the usual sizes, so there is one set. `protocol/measures.rs` has what a page and a window need, beside `spacing.rs`, `style.rs` and `columns.rs`, and `Theme` has no such numbers of its own.

A window grows when more is opened beside the model than it has room for, and cannot be made narrower than what is open needs. That is proved, and the smallest window is photographed. Before, the app closed by itself when a window with both columns was made narrow: AppKit counts the width of the list twice, and a model narrower than the list was a layout without an end.

## D449: How work ends is the core's to say

`protocol/finishing.rs` says what an agent's report adds for the one that started it, what the person reads under work that ended, when the app speaks for a model that said nothing, what follows when no agent moves any more, and what a model may name a project. `ending.rs` has the words of the report. Proved: every fault that is left and every question is reported, an answered request never ends in silence, and nobody waits for agents that stand still.

These rules were still in Swift after the assistant's others had moved.

## D450: Whose choice of a model holds is the core's to say

`protocol/choice.rs` says whether the project's choice of a model, the one in the settings or Auto holds, whether an agent may have the model that another one named for it, and how hard a model is asked to think. Proved: a model that somebody chose is the one that is asked, whether or not it can answer now, and the card offers another (D808); what was chosen on the device gives way only to the project's own choice; no agent takes work off the device or to a company that was not allowed, what the person said for a project comes first, and a model is asked only for what it takes.

## D451: When another version's files may be written is the core's to say

`protocol/bringing.rs` says when what another device or a repository has may be written into an open project, and whose name a version has. Proved: nothing is written under somebody's hand, beside a save or into a project that was closed, and no address is ever the name on a version.

Before, a finger that landed while the two models were compared was not looked at again, so the files could change under it.

## D452: What reaches whom is the core's to say

`protocol/reaching.rs` says whether words that the person wrote meanwhile go to the model at work, when an agent whose model failed gets another one, whose session an agent may read, and who may be given a question. Proved: words never go to a model that the person has turned away from, their own choice is never changed for them, and nobody is given their own question.

## D453: What is let go when there is too much is the core's to say

`protocol/letting_go.rs` has how much is kept of a list that only grows, how long the titles and task lists of agents may be, and what a small model hears of the project memory. Whether Auto works with a team is in `choice.rs`, and which number a name gets that others have in `names.rs`. Proved: the newest is never let go, and what a small model is told always fits. `kernel.rs` says which guides an agent needs, and `answering.rs` how long a token serves.

## D590: The core sets formulas

The owner sent a picture of an answer with `\times` and `\text{N}` in it and asked for formulas to be shown properly wherever they can occur.

`formulas.rs` finds them before anything else reads the words, because Markdown takes the backslash of `\(` away and a `_` or a `|` for its own. It knows `\( \)`, `\[ \]`, `$ $`, `$$ $$`, environments such as `align`, and a block of code called `math`. `formula_drawing.rs` sets them with the crates `ratex-*`, which do what KaTeX does, without JavaScript, and hands out outlines. So the app needs no font and no web view, and another platform only fills shapes. `formula_words.rs` says them in letters for a notice and in words for a voice.

`protocol/formulas.rs` is proved: only its partner ends a formula, none goes on after an empty line, `$5 to $10` stays two prices, nothing is taken out of a table or a heading, and a line never ends between a minus and its number. Not proved: that the crates set a formula as it is meant.

- What cannot be read is shown as it was written, in the letters of code. Letters that the fonts of formulas lack are shown as words.
- While an answer comes in, a formula waits until it is whole.
- "Copy" copies the LaTeX.
- In a report the formulas are outlines too, sharp at any size, but they cannot be searched for.
- Not built: chemistry (`\ce`), which would bring a second engine for patterns.
