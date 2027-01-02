# Decisions: several agents behind one project

The rules themselves are D70 to D86 in [the charter](../charter.md). These are about the app that carries them out.

## D87: `Team` gives every agent what the core says it is owed, in one loop, and saves the tree before it does

`App/Agent/Team.swift` puts every event through `tree_step`, writes `.agents/team.json`, and only then starts a request, a tool, a check or a wait, each with a deadline. The file holds the tree, the topology it runs under and what the app keeps of each agent, so the three never disagree. It is written after every step and leaves the pictures out. A project that is opened with somebody still at work offers to go on.

The assistant alone keeps the loop it had, in `AgentSession`. It is also what a model on the device gets, so nothing of the agents ever asks a model elsewhere for a person who chose to stay on the device.

## D88: Among several agents a change is refused only when something it writes was changed since its agent read it

The assistant alone is refused after any change by the person, because it is cheap to look again. Two workers that change different files would refuse each other all the time that way. So the document keeps a version for each file and each value, and `change_lands` compares only those that are written.

## D89: Earlier turns of a thread are plain words, as they are for the assistant alone

A turn begins with what was said and the model as it is now. What tools gave in earlier turns is gone. A thread that lives for weeks stays cheap, and nothing stale can be edited.

## D197: A thread takes the place of the panel at the right, and is a screen of its own on a phone

The conversation with the assistant and one thread are read side by side, and the core's rule for columns stays as it is. The list of all threads has the same place, one step back. Under the answer to a request a line leads to each thread it started, with moving dots while it works. Workers are not shown: what they do is one line of the thread that started them.

## D198: The choice of a team belongs to the project it is made in, and to the settings where no project is open

The names on screen are Auto, Solo, Workers and Threads. The person's choice of a model holds for every agent; with Auto each role gets the model and effort the content pack names. Solo stays the usual choice until the others were tried with real models, because what they cost is not measured yet.

## D199: What one agent learns, the others can read in the project memory

_Changed by [D577](saving.md): there is no limit to how long an entry is or how many there are._

A project has one memory of at most 32 entries of 600 characters, saved with the tree. Every turn names their titles, and an agent reads them when it needs one, so they cost little in requests that do not. An entry with the same title is replaced. The person finds the memory under the list of sessions and can delete what is in it.

It was called shared notes at first. What was saved then is read as before, and older conversations that call `write_note` and `read_notes` reach the same tools. Every agent has it, whatever its role and whatever the team (D240).

## D200: Everything said in a conversation has a bubble, teal for the person and grey for the assistant

The assistant's words used to lie straight on the veil over the model, where they were hard to tell from the model and from the next message. The person's bubble is a light shade of Tau's teal and stands at the right. The assistant's is grey and stands at the left, as are the task a thread was given and what went wrong. Both are solid, so the words keep a contrast of at least 9 to 1 whatever part lies behind them.

## D202: Every session can be opened, shows its steps and keeps a list of tasks

This takes back what D197 says about workers. The person chose a team, the assistant shared out the work, and nothing on screen said so. Now each agent is a session: a row under the message that started it, indented under the session it belongs to, and a page with its conversation, its steps and its result. The steps are the calls of its tools in plain words, with the time each took and the picture where it looked at the model. They are written by the app, so they show what happened and not what a model says about it. The assistant alone shows its steps too.

Every session but the one at the top keeps a list of tasks with a tool of its own. A finished worker leaves its seat in the core as before, and the app keeps the last 60 to read. Tasks, all sessions and earlier steps open in a drawer. What one can do with a session is a menu, because it is a handful of short commands.

## D203: The team the person chose decides whether work is shared out, not the assistant's thrift

The roles tell the assistant to do the work itself where it can. With Threads chosen, that read as leave to start none. The content pack now has words for each team, read after those of the role: a request that touches two or more parts, or asks for more detail in the whole model, is shared out. A question, a value or one small change still is not. The team is chosen in the menu behind plus and in the project's settings. The composer has no button for it.

## D204: On an iPad on its side the tree, the model and the open session stand side by side

While a session is open at the right, the column at the left shows the tree of sessions in place of the projects, with the open one marked. It is the same column with the same width, so the core's rule for columns stays as it is, and an iPad held upright still shows one of the two. Closing the session brings the projects back.

## D205: Another team chosen during a pause ends what was paused

Agents that are at work keep the rules they began with. A pause counted as work, so a project that stopped for want of credit, or because the app was left, went on under the old team when the person had chosen another and asked for something. Nothing said so. Now their next request ends what was paused and begins with the new team, and what was made stays in the project. "Go on" still finishes the paused work as it was begun. With Auto nothing is ended, because the person chose no other team.

## D207: A conversation shows what it sent to other sessions and what came from them

The tree of sessions under an answer said who was started and how far they were, but not who said what to whom. Now the app writes down everything that passes between two agents, on both sides: a task, words, a report, a question, a stop and a resolve. No model is asked for it. The conversation shows it by its direction, as Claude does.

| What passed                             | How it shows                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Down to a session this one started      | An arc to the session's name: under the answer at first, over it since D239                               |
| Up from such a session                  | An arc over the answer that rests on it                                                                   |
| Down and answered in the same turn      | Only the arc over the answer                                                                              |
| From or to the one above, or one beside | A grey line, such as "From Box, sent to Clasp", that opens to every message and the way to the other side |

A session at work shows how many of its tasks are done, with no moving dots. One session opens with a tap. Several are a number, and a drawer asks which one. The assistant writes a session's name as a link to its number. A session keeps its former numbers, so an old link still finds it. Conversations from before this show the sessions they started and nothing more. The whole tree stays in the drawer of all sessions. The page of all sessions has since taken the place of that drawer, and a session one mark that says how it stands (D239).

A resolved session says who resolved it and can be reopened without a message.

## D208: The task list looks like Claude's

A finished task has a blue tick on a pale disc and struck words, and a blue line leads on to the next task. A task at work has dots on the same disc and bold words, and one that waits has an empty ring. The drawer says "2/4 tasks", with its close button at the left as in every drawer of a session. The header of a session holds its state, name and count in one pill, and a tap on it opens the tasks.

The blue is Claude's. It is the one place in the app with it, so that what is done stands out from what is not.

## D226: The task list stands in the session where it last changed

A session's conversation shows the list as a card at the turn that last changed it, before the answer of that turn. While the session works, the card stands over the steps that go on. There is one card, which moves with each change, so no old copy says something else. The header and the drawer keep the list too.

The card is drawn as Claude draws it in a thread: a ring that turns for the task at work, dotted rings for those that wait, and no line between them.

## D217: Work has no limit on its cost, its length or its agents

A request with five threads on a car stopped after five minutes with 7 of 22 tasks done, because it had cost two dollars. The number was ours, not the person's. So the limits on cost, on answers of models, on steps in a turn, and on agents and messages in a request are gone, and with them the time after which an answer, a tool or a measurement was given up. This takes back the limits in D77 and in the first design.

What still ends work: the model finds nothing more to do, the person presses Stop, credit runs out, a connection stays silent for five minutes, or an agent fails five times in a row. A fault is sent back three times at most, then the person is told. How many agents work at the same moment stays limited by the eight seats. That makes nothing stop, others only start later.

An agent that waits while nobody it started is at work is told so, and that counts as a failure. Without it such an agent would ask its model again at once, for as long as there is credit.

The proof that every request ends by itself went with the limits. What is proved instead is that only an answer of a model makes more work, and that an agent which does not fail again and again is never cut off.

## D209: On Auto, an agent may name the model of one it starts

Every role used the same model, so a quick measurement cost as much per word as the hardest part. Now `start_agent` takes an optional model beside the effort. It offers one for quick, one for ordinary and one for demanding work: the first of each kind in the pack's `routes` that Tau offers and the person allowed. So a new model needs no new build. Without a name the session's default answers (D219).

The person's choice of a model still holds for every agent, and then the tool does not mention models at all. What an agent named is kept with the session. A thread that is written to later follows a choice the person has made since, and returns to what was named when they go back to Auto. A named model that cannot answer gives way to the default.

## D219: A session's model comes from the project, and the project's from the settings

The content pack named Opus 5.6 for every role, so with Auto a session did not follow what Auto picks. The pack now says only how hard a role thinks. A project can have a model and an effort of its own, as it has a team (D198). Without one it follows the settings. The order is the project's choice, the choice in the settings, then Auto, which takes the first model that can answer in the pack's `routes`. A choice that is gone or paused gives way to the next in that order.

A model picked in an open project is that project's own. Before, it changed the model of every project. The project's settings and the list of models both offer "As in the settings".

## D216: An agent goes on with a session that exists, and cannot start a second one for the same work

One project ended up with two sessions of the same name. The first had finished its part, and the second knew nothing of it. Two things could lead there. A new turn of the assistant did not say which sessions exist or what their numbers are, because earlier turns are plain words (D89). And an agent that wrote to a session without a seat was refused, though the person's own words open it again.

Now a request names the sessions its agent can write to, with their state and last words. `message_agent` reaches every one of them: a thread that made room or was closed gets its seat again, and a worker that has finished is started again in the same session, with what was said in it. A number from before still leads there. `start_agent` refuses a title that a session of the same role under the same agent already has, and names that session. So a second one takes another title, on purpose.

Three tools are new. `list_agents` shows the sessions as they are now, `read_agent` shows what was said in one without disturbing it, and `rename_agent` gives one another title when its work has changed. The core decides about seats and permissions as before.

An agent can also go on with a session that the person closed. New words from the person on that part are a reason to open it, and a second session would know nothing of the first.

## D218: What the person stops is left alone, and a question can be answered with a tap

An agent could go on with a session right after the person had stopped it, because writing to a session opens it again (D216). Now `message_agent` and a second `start_agent` for it are refused until the person has spoken to the agent that started it. From then on the session is listed as stopped by the person, and the agent reads in their words whether they want more of it. Writing to the session takes the mark away. Stop for everything marks nothing, because people often say to go on after it.

`ask_person` takes 2 to 4 choices beside the question, each with a title and a line on what follows. They stand under the question while the session waits. A tap sends the title as the person's own words, and the composer stays for any other answer. The choices are kept with the question, and an agent that is told of the question reads them too. The assistant in the main conversation still asks by answering, without choices: the core keeps `ask_person` for threads.

## D223: The main conversation reads what the person writes in a session, and speaks only when it moved something

A session knows only its own part. What the person writes there may be work for another one, and only the main conversation can start a session. Now it gets a copy of the words when Threads is the team. The session answers the person as always. The main conversation can write to another session or start one, and tells the first one what it moved.

Nobody waits for the main conversation then, so its words are dropped unless it started or wrote to a session, stopped or closed one, or changed the model. So the person does not get two answers. The report of the session that was told is dropped in the same way, and a report of work that was moved is not. When the person writes in the main conversation meanwhile, that is answered as always. While it is at work on a request, copies wait for its end.

A tap on an answer that the session offered is not copied, because it belongs nowhere else. Every other message in a session costs one more request to the main conversation's model.

## D227: All work in a project is stopped by pausing the project, in its settings

“Stop all” stood over the conversation and in the list of sessions. It ended everything for good, one tap from where people scroll, and the next report could start work again. Now the project's settings have “Pause project”, at the bottom of Setup because it is rarely used, and both buttons are gone. The composer's own Stop still ends one answer, and each session still has its own.

While a project is paused nothing begins in it. A row with Resume takes the place of the composer, also in a session. The model can still be turned, measured and changed by hand. What was under way keeps where it was and goes on with Resume, also after the project or the app was closed. Pictures that were sent with a request to the assistant alone are not kept once the project is closed.

For several agents it is one more reason to pause in the core, `Held`. The person's words do not end it, because only Resume does. The assistant alone has no tree, so `AgentSession.start` begins nothing in a paused project. There is no tool for it: an assistant that could resume a project would undo what the person did, and one that paused its own would stop in the middle of the answer.

## D236: Whoever starts others only leads, and only those that start nobody work on the model

_D243 replaces the part on who works on the model: threads do the work themselves, and the assistant of a team reads, measures and looks. The table is how it was._

With Workers and Threads the assistant had every tool, and its instructions asked it to share the work out. So it could just as well do the work itself, or look at the model again after each report, while the person waited for it. Now the tools follow from the role. A role that can start others leads, and has no tool that reads the model's text, looks at it, measures it or changes it. That follows from `starts` in the topology, so a team that is added later cannot say otherwise. The core refuses such a call and the app does not offer the tool. The grants stay as they were, because they are what a role may hand on (D75).

| Team    | Leads                                                                          | Works on the model |
| ------- | ------------------------------------------------------------------------------ | ------------------ |
| Solo    | nobody                                                                         | the assistant      |
| Workers | the assistant                                                                  | workers            |
| Threads | the assistant leads threads and has workers for small things, threads lead too | workers            |

One that leads still reads the size, the parts and the parameter values, because without them it could not tell what a request is about. It steers the app: it opens, names and pins projects, and keeps the project memory. The app still measures the whole model at the end by itself, with no model asked, and one that leads has each finding corrected by the agent that made the part.

Those that lead may take at most half of the places at work, so there is always one for somebody who works. With Threads eight agents work at the same time, four of them leading at most. When every place is taken, the app waits for one before it answers `start_agent`, so that no model is asked again and again.

What each agent is told about who does what is written from the same topology, in `RoleBrief.swift`, so words and tools cannot differ. The content pack holds how to do it: `lead` for the assistant of a team, `thread`, and a text for each team. An app from before reads `coordinator` as it did.

This takes back what D203 says about a value or a small change: with a team that is led, one worker gets it. So a small change takes longer there than with Solo. For that reason Auto now works alone for a quick or an ordinary request and takes Threads only for a demanding one. What the difference costs is not measured with real models yet.

## D237: An agent has the model and effort its starter names, and the project's when none is named

The assistant of a team always thinks at low effort, because it hands work out and passes on what came of it. With Threads the workers it starts itself do too: they are for small things, and what needs thought gets a thread. The core decides both (`effort_of`).

Every other agent takes what `start_agent` names for it, a model, an effort or both. What is not named comes from the project's settings, then the settings, then Auto (D219). This takes back a part of D209: a model the person chose is now the usual one and no longer the only one, so the tool offers others beside it. A company the person did not allow is never offered and never used, and a model on this device still answers alone.

## D240: Every agent has the project memory, and every session keeps a task list

The memory was a permission of a role, so an inspector (now a helper, D243) had none, and Solo had none either. Now the core gives it to every role in every topology (`ALWAYS`), so no team that is added later can leave it out. A helper reads it and does not write it (D243). It still goes by what it sees, but it learns what was settled, such as a size the person chose. The assistant alone reads and writes the same memory, which is saved with the project and shown in the list of sessions.

A model on this device has room for a few tools only. It gets the newest entries with the request, up to 1,200 characters, and cannot write any.

The task list needed the permission to look at the model. D236 took that from threads, and the list went with it. It needs no permission of a role any more. The assistant in the main conversation has none, because the person follows it by what it says.

## D243: Agents organise themselves, and the core bars only what the shape of a team needs

There were three roles for the work on the model, a builder, a reader and an inspector, each with tools of its own, and one that led had none for the model. The one that leads had to pick the right role, and a wrong pick could not be put right by the agent itself: a reader found the fault and had no tool for it. A list of tools for each kind of work also says what an agent is good at, which the next model makes wrong. So every agent now has every tool, and four bars remain. Each has a reason that does not depend on how capable a model is.

1. **Who starts whom**, and with that how deep a team goes. In Workers the assistant starts workers and helpers. In Threads it starts threads and helpers, and a thread starts helpers. Nobody else starts anybody, so there are never more than two below the assistant. Whoever has nobody has no tools to write to them, wait for them or stop them.
2. **A helper finds out and reports.** It reads, looks things up, measures, looks, reads the memory and keeps its tasks. It changes nothing: not the model, the project, the app or the memory. It is the one role with a purpose, so that the work stays with those the person can follow.
3. **The assistant of a team leaves the change of the model to the others.** So the work is done in the threads or by the workers, and the assistant is free to answer. It reads, measures and looks itself, to answer the person or to see whose work something is. This is one constant in the core, `HANDED_ON`. With 0 there the assistant changes the model too, and nothing else has to be written again.
4. **One of them holds the project, and one that the person can write to asks them.** Creating or opening a project takes this one away from the others, so only the assistant does it. A worker and a helper have no place where the person answers.

| Team    | The assistant                                | Does the work | Finds things out                         |
| ------- | -------------------------------------------- | ------------- | ---------------------------------------- |
| Solo    | has every tool, and starts nobody            | the assistant | the assistant                            |
| Workers | starts workers and helpers, changes no model | workers       | everybody, and helpers for the assistant |
| Threads | starts threads and helpers, changes no model | threads       | everybody, and helpers for both          |

What is left out beside this has to do with the phone and not with the team: a model that takes no pictures gets none and measures instead, a model on the device has a short list of its own, and the assistant has no task list because its conversation has no place for one.

A thread that wants a helper and finds every place taken hears so at once and goes on by itself, because it can do everything a helper can. Only the assistant of a team waits for a place. So all places may be taken by threads, and the rule that those who lead take at most half of them is gone.

Which tool an agent has is one function in the core (`offers`). Before, the core knew permissions, and the app turned them into tools with exceptions of its own that no proof saw. Now the app has no such rule. What is proved, for the teams that ship and where it says so for any other:

- An agent is offered only tools that the machine lets it run, in any team and any tree. The machine refuses nobody a tool they are allowed, but for the assistant of a team and `HANDED_ON`.
- Nobody lacks a tool for another reason than the ones above, tool by tool, with and without pictures.
- One that only finds out is offered nothing that changes anything, in any team.
- Below the assistant only a thread starts anybody, and only helpers, which start nobody.
- Whoever does the work can read, change, measure and take back without anybody else.
- Whoever can wait can also write to the one it waits for, read it and stop it.
- Nobody waits for ever. There are two ways to wait. An agent rests until one it started reports, which always lies in a layer below and is at work, so that there is no ring. Or its `start_agent` waits for a free place, and only while somebody outside that queue goes on (`place_comes`). Otherwise it hears that there is no place.

The proofs begin where the core ends. That a model answers, that a tool comes to its end and that the app carries out what it owes is not part of them. A model that asks for the same thing again and again is stopped by the person.

Two ways to get stuck were found by this. In Solo the assistant could rest for a thread that itself waited for a place, and the app took the assistant for somebody who would soon be done. And an agent that waited for a thread that works for the person alone, and so reports to nobody else, was asked again at once, without end.

A project from before is carried over as it stands (`tree_carried`), also with agents at work: a builder is a worker, a reader and an inspector are helpers. An app from before has threads that only lead, so the content pack keeps their words under `thread`, and those of the threads that work are under `workingThread`. It also keeps the three old roles. What the new words do with real models is not measured yet.

## D244: Solo reaches the threads there are, and everyone takes back only their own change

In Solo the assistant starts nobody, and for that it also had no tool to write to threads that the project already has. When a project has threads, a request in Solo now goes the way of the other teams: the assistant does the work itself, and can write to a thread, read it, wait for it, answer it and stop it. A worker that has finished is not reached, because writing to it would start it again.

In a team nobody could undo, because the newest change may be somebody else's. Now `undo` there takes back the newest change of the agent that asks, also one from an earlier turn, because “take that back” begins a new one, and only while nobody has changed the same file or value since (the scene decides that, and it can no longer change between the check and the step). It puts back what that change wrote and leaves the rest, as a change of its own that the person can undo. When nobody else is at work and the agent has no change of its own left, the newest change of all is meant, as when a person asks for it.

## D249: The way back from a thread leads to where the person opened it

D239 put the page of all threads beneath every thread, also when a name in the conversation was tapped. The person then had to go back twice, through a page they had not opened. The owner asked for the conversation, the thread, and straight back. The first answer went too far: a thread took the place of the page also when it was chosen there, and a worker always lay on top of the thread that started it, even for somebody who had never been there.

The owner then gave the rule: back returns along the way that was taken. What the person opens lies on top of what they look at, and nothing else is put there or taken away. So back from a thread is the conversation for whoever tapped its name there, and the page of all threads for whoever chose it there. "All threads" in a thread's menu opens the page on top of the thread. Going to the project's own conversation goes all the way back. Beside the model on a wide screen the arrow follows the same rule. When there is nothing beneath, there is no arrow, and the cross closes the thread. Since D1110 the two never stand side by side.

The rule is `trail_step` in the core, and only `AppModel.follow` changes the trail. Proved with Kani: from any place, opening something and going back is exactly where the person was, with all that lay beneath. The step sees only how long the trail is, and is proved for every length a number can hold, so repeated steps back pass every place, the last first. The same thread can lie there twice, when somebody came by it twice. CI walks three ways in the real app and reads where back leads (`threads-hop`).

## D266: A thread can make its own variant, and the assistant or the person chooses one

Several threads used to change the one model together, which is right when each makes a part of it and wrong when each tries another answer to the same question. So `start_agent` takes `own_variant` for a thread. Its work lands in an idea of its own (D260), named after the thread, and the main model stays as it is until one is chosen. Two or more work like this at the same time.

Variants start with the person: they asked for several versions, or said yes to an offer. Each is a whole thread's work, and weighing them takes the person's time, so the assistant never starts them on its own.

The idea is started with the first change, from the version that the thread has read, so a thread that only answers leaves nothing behind. Until then the scene gives it no right to change anything. Once its idea was used or put away it is told so, and its next change starts a new idea from where it is then. Nothing it does ever lands in the main model by itself. A thread that is set aside, stopped or resolved keeps its idea, for the person to look at.

`choose_variant` takes the idea of a thread that has finished into the model of the one that started it, with care: where both changed the same thing the person is asked, as D149 says. The others stay open, because only the person puts away what they may not have seen. When the person asked for variants to pick from, the choice is theirs, and the assistant shows them side by side (D265). To compare them itself it can measure and look at the variant of any thread, with the thread's number.

Who may choose is decided in the core with every other tool: one that starts threads, and the assistant where threads are left from before. Whoever is offered the tool can take the variant of every thread that it started, in any team and any tree (`every_tool_on_offer_can_be_run`), and nobody else can (`what_every_fitting_tree_is_like`).

## D267: Variants are a setting, for the app and for each project

The assistant may make versions beside the model, or not. The app's settings have the switch **Variants**, which is on from the start, because nothing is made before the person asks (D266). A new project begins with it and keeps it (D818). It is on or off at the same place as the project's team and its model.

While it is off, nothing new is started: `start_agent` has no `own_variant`, `history` has no `start_idea`, and both say where to turn it on, so that the assistant can tell a person who asks. A request that was sent before the switch was turned is refused when it arrives, and a thread that has not started its variant yet does not. What there is already stays: a variant that was started goes on, and ideas can be compared, kept and put away. The person's own ideas from the history are theirs and do not depend on it.

## D285: A thread keeps what it measured last and what it changed, and is told whether that still holds

This adds to D89. A turn still begins with plain words and the model as it is now. Beside them an agent now gets the files and values it changed in earlier turns, up to 24, and its last measurement. A thread that models by itself used to begin by finding out again what it had done.

Somebody else may have changed the model since, so nothing is told without saying whether it still holds. Each file is kept with a stamp of its text as the agent left it, and a measurement with a stamp of the whole model taken just before and just after it. An agent measures one recorded version of the idea it works in (D260), so the two stamps are the same there, and they count the place and the values of whatever stands beside the first thing. The core compares them with the model as it is now (`left_since`, `still_measures`). It is proved that "as you left it" and "the model is the same now" are never said of anything else. Where it is not certain, the agent hears that it has changed. A model that was changed and changed back is the same model, so its measurement holds again.

What is recalled never counts as having read the model. Whether a change may land goes by what the agent read in this turn, as before. It is kept in the file of the team, so it is still there after the app was closed.

## D286: The person is told outside the app when work ends, stands still or waits for an answer

A request goes on while the person is in another app, and until now they had to come back to see how it went. Each project has at most one notice. It is shown only while they are away, it goes when they come back or the work goes on, and one that says "done" never covers a question. The core decides that (`notice_step`), with proofs. Threads that report to the main conversation bring no notice of their own, but a question of theirs does as soon as it is the person's. A tap opens the project, at the thread or the answer.

The notices are made on the device and pass no server. That also means that there are none for work the system does not let go on in the background.

iOS lets an app show quiet notices without asking first, so nothing interrupts the first request. The settings have a switch, and a button to have them on the Lock Screen too, which is when the system asks.

## D287: The project memory says what it drops, and an entry can be pinned

_Changed by [D577](saving.md): nothing makes room any more, and nothing is refused. A pin now keeps an entry among those that every agent is told of._

This adds to D199. When the memory was full, its oldest entry went without a word, and that is often the choice everything else stands on. Now the agent that writes is told which entry made room and what it said, so that it can save it again, and the person sees it among the steps. An entry can be pinned, by the person on the page of threads or by an agent for what the whole project goes by. The oldest entry without a pin makes room, and when all 32 are pinned a new one is refused with words that say what to do (`memory_room`, proved). Only the person takes a pin away, but an agent can still take a whole entry out, because it has to be able to correct what is wrong.

## D288: A thread that nobody used for a week is resolved

The list of threads only grew, until somebody tidied it. Now one that nobody wrote to, that said nothing and that was not looked at for seven days goes to those that are resolved, and its page says why. It is not done while the thread, or one it started, works or waits for the person, nor while it has something they have not seen. So somebody who was away for two weeks finds everything where it was. Nothing is lost by it: a message opens the thread again. The app looks when a project is opened and when the person comes back to it. The rule is `resolves_by_itself`, with a proof.

## D1000: Everything the app owes an agent has a time, and the core gives the answer when that is over

On 31 December 2026 every thread of a project stood still for half an hour behind one measurement that did not end. The proof that a request comes to rest assumed that the app always answers, and nothing made it do so. A tool, a check and a request had no limit that held for all of them.

Now the tree has a clock (`due_step` in `core/src/protocol/due.rs`). It keeps the time left for every seat that is owed something: 30 minutes for an answer of a model, 10 minutes for the tools of one answer together, 5 for a check, and 5 seconds more than the pause before a request is sent again. `Team.swift` says once a second how much time passed. When a seat's time is over, the core itself takes the answer that says "this did not come", and the agent reads what was not finished and what it can do instead. So there is no deadline that the app could forget, and a new kind of work needs none of its own.

The same thing asked for again starts no new time. A change that lands during a check asks for the check again, and other threads could otherwise keep it from ending for ever. One tick takes off at most two seconds, so an app that was asleep does not spend everybody's time at once.

The times are longer than any work that ends. They are not what makes waiting short, but what makes sure that it is over.

## D1011: That a request comes to rest is proved from a running clock alone

`specs/agents/AgentRuns.lean` had one assumption about the app: that it answers what it owes. `a_run_comes_to_rest_by_the_clock` has none. If no model answers any more and the person does nothing, the tree is idle or paused with its reason once enough time has passed. What it needs of one step, that time is never given back, is proved with Kani on `due_step` itself (`core/proofs/src/due.rs`). What is left to assume is that the clock runs. It runs on the main actor, which waits for no kernel.

## D800: A session stands in one of four ways, and nobody chooses which

The owner looked at a list of threads that said Paused though nobody had paused anything, Done and Stopped beside each other, and asked for fewer and truer words. This and the decisions up to D817 are one design. Its tables and its reasons are in the report _Rev0 thread statuses and models_ in Tau's research, and its rules are in `core/src/protocol`: `status.rs`, `resolving.rs`, `switching.rs`, `failing.rs` and `agents.rs`, proved with Kani, with the races between them in `specs/threads`.

A thread or session stands in exactly one of four ways, Working, Needs you, Failed or Idle, worked out by the core from the tree and the record each time it is shown. Nothing stores or chooses a status. Tasks follow the status and never decide it. A failure of the coordinator's model ends the coordinator's work as failed and stops no thread. Its workers and helpers are part of its turn. They end with its work, and show Idle "Interrupted", and they go on where it reads on.

This replaces the marks of D239.

## D801: Resolved is a switch beside that, and an agent cannot hide what the person has not seen

Resolved is a switch beside the status, and only a thread without a seat can have it. The person may always resolve, with their hand or by telling an agent to: the agent's call then names their message and quotes it. Without that an agent resolves only a thread it started, with nothing the person has not seen, that rests on no question, that they did not interrupt, and that is not at work on words of theirs. Their word through an agent is their newest on the thread, or it counts no more. That work stays theirs over a question that somebody else answers, and while their words wait for a seat. Time resolves only what rests, with nothing unseen, after a week.

## D802: No agent stops a thread, and Stop leaves the other threads alone

No agent stops a thread. `stop_agent` is for workers and helpers only. Resolving ends whatever runs in the thread and below it in the same step, and drops their questions. The person's Stop in a thread makes it Idle and says "Interrupted". Stop in the main conversation interrupts the coordinator's answer and its workers, and no thread.

This replaces the part of D216 and D218 by which an agent stops a thread. Pausing a project (D227) stays, and is called putting it on hold.

## D803: A model changes only when the person asks for it, and their newest word counts

A model changes only on the person's ask. Every message and every choice of the person's has a number, given by the core in the order they came, on one counter for the whole project. An agent that changes a model names the number and quotes at least three words of that message, or all of it, and the app checks the words in that message. An instruction counts only if its number is higher than the one in force. A refused call changes nothing and tells the agent to ask the person in its reply. Their next message is a fresh instruction. A thread changes only its own model, and a worker none.

## D804: “Use only this model” holds until the person lifts it

"Use only this model" holds for every thread over its own choice, and is the project's model too, until the person lifts it or names another model for the project. Lifting it gives each thread its own model back. Another model picked in the main conversation meanwhile is the new limit. A choice in one thread's menu afterwards counts for that thread.

## D805: A change of model counts from the next request

A change of model counts from the next request, also in the middle of a turn. The request under way goes on and its answer is kept. An answer is marked with the model its request was sent to (`Made.model`), so what one model thought is never sent to another as its own thinking.

## D806: Two threads may have one title, and a number tells them apart

Two threads may have one title, and a start is never refused for it. A title means a thread only when exactly one has it. Otherwise the agent is given the numbers. The person sees the number beside a title that is not unique.

## D807: What the person writes in a thread always leads to work going on

The person's words in a thread always lead to work going on. An open thread takes them. A resolved one is opened again. Where another thread took over, the person chooses between that one and this one. A "replaced by" link always leads to an open thread, or is taken away.

## D808: A model that is out is asked once, and the card offers another

A refusal that Tau marks "never retry" is never sent again by the app, whichever of Tau's two forms it comes in. The list is Tau's own (`refusals.ts`), copied into the core and checked against it by `scripts/lint.sh`. Five of the names mean "this model does not answer for now": the card then offers another model, and says when the model is back where Tau says so. Where the next request goes to another model anyway, by the app's pick or the person's, the work goes on. A failed turn leaves a card and no entry in the conversation.

The card is that of D545, which gains a case.

## D809: News is what ended out of sight

News is every end of a turn, a question, a failure and a landed change that the person has not seen. Words on the way are none. The dot shows on an idle and on a working thread with news. Only a thread that needs the person or failed is counted on the button and told of outside the app, and never a worker.

## D810: What an older app saved is read into the new states

Whatever an older app saved is read into the new states on opening: every record, every reason to pause (one that this app does not know, the old one for a coordinator without an answer, and a hold that the project itself no longer has, read as "the app left"), every link, and the person's old messages, which get the numbers 1 to n.

## D811: Sessions of workers stand in the same four ways

Sessions in the Workers setup use the same table. A worker's session that finished is resolved by itself. One that failed or was cut off stays in sight.

## D812: A project has one record of models

The project has one record of models. `Project.model` is the coordinator's, which always asks it, or the limit. A change by hand in the project's settings is the person's instruction and lifts "only this". Helpers ask what their starter asks. D819 and D820 say what threads and workers ask.

## D813: Whose wish counts for the model of a new thread

At a start the person's quoted word for that thread counts first, then "only this", then what the project gives to new threads (D820). The starter's own wish counts only while all of that leaves the choice to the app, and never for a model that they cannot use.

This narrows D237, by which `start_agent` may name a model.

## D814: A thread keeps its first number

A thread has one number for good: its first. Links, tools and screens use it. The number of its seat in the tree may change and is never shown.

## D815: When all places are taken, the person’s words wait and are not lost

When no seat is free, the person's words wait in the thread, which shows Working "Waiting for a free place", and it is seated as soon as a seat is free or a thread at rest can give up its own. A thread that gives up its seat comes back as it left.

## D816: What the app left in the middle has one offer to go on

Work that the app left in the middle has one offer to go on, in the project's own conversation, for all of it. The tap takes away every reason to stand still but the project's hold, and what still stands in the way says so again. Writing anywhere in the project goes on as well, also in a thread that has to wait for a seat. Nothing else does: no seat is given and no work goes on by itself.

## D817: What arrives for a stopped coordinator waits for the person

A coordinator that the person stopped, or whose model failed, is not woken by a report, by a message of a thread or by a copy of what the person writes in one. All of it waits, also what its last request had carried, until the person writes to it.

## D818: The app's defaults reach a project once, when it is made

The owner picked Opus, began a project, picked Sonnet in the app, and the project went on with Sonnet. A project now gets the app's defaults for model, effort, design, team and variants when it is made, and has them as its own from then on. "As in the settings" is gone from a project's settings, because following is what went wrong. Where a project's setting is the same as the app's default, its settings read "Default (Opus 5.6)". That is a comparison made when it is shown: when the default changes, the project keeps its own and the word goes. A request that begins without a project keeps the defaults of its start, and the project that it makes gets those.

A project from an older app may lack some of the five, because it followed them. It keeps the defaults as they were when this version was first opened, which are written down once and never changed (`ProjectSeed.before`). A pick for a project that was deleted meanwhile does nothing. Before, it changed the app's default.

The rule is `setting_from` in `core/src/protocol/choice.rs`. The kernel for new models and the instructions for every project stay settings of the app, as their names say.

## D819: A thread keeps the model it started with

A thread has its model, and how hard that thinks, from its start. A change for the coordinator or for new threads changes none that there is. Three things do: the person's word for that thread, "use only this", and lifting that, which gives each its own back. In the Workers setup the workers that the coordinator starts do what threads do in the other, so they keep theirs too (`keeps_own_model`). This replaces "As in the project". When a model is out, the card of a thread changes that thread alone.

## D820: The coordinator and new threads each have a model

A project has the coordinator's model and that of new threads, which is the coordinator's until the person picks another. Both stand in the project's settings and in the list that the composer opens. The second is shown only where the coordinator starts agents with a model of their own (`starts_with_own_model`):

| Team    | Choices               |
| ------- | --------------------- |
| Solo    | Model                 |
| Workers | Coordinator, Sessions |
| Threads | Coordinator, Threads  |
| Auto    | Coordinator, Threads  |

With a model on this device the assistant works alone and nothing leaves it, so there is one choice in every team. Where the coordinator only leads, effort stands with the second choice, because it always thinks as little as it can itself.

These three are proved with Kani for every record and every setup, and `specs/models` checks them in every order of up to nine steps, over two projects.
