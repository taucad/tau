# Decisions: the assistant at work

## D190: A request goes on while the person is in another app

The assistant's loop runs on the phone (D6), and iOS suspends an app a few seconds after it leaves the screen. That cut the connection, and the person came back to “The network connection was lost.” Each request to Tau now holds a continued-processing task of the system (`App/Agent/AwayWork.swift`), so answers arrive and models are built while the app is away. The system shows it on the Lock Screen and in the Dynamic Island, with a way to stop it. It says which step this is and what is being done, and at the end that the answer is ready or that the app has to be opened to go on. It never says the project's name or the person's words, because others can read a Lock Screen.

Nobody knows how long an answer takes, so its bar shows time and not work: half way after two minutes, and ever slower. The words beside it say how far the request really is. The system ends a task whose bar stands still.

A model on this device still stops when the person leaves, because it needs the graphics processor. For the same reason the assistant gets no pictures of the model while the app is away. It is told so, and goes by the measurements.

## D191: A step that broke off because the app was away is asked for again. A network that fails on the screen is still reported

The system may refuse the task, and can end it at any time. Nothing of a reply is acted on before all of it is there, so asking for the same step again repeats no change. Tau may charge for the part that was lost, so one step is asked for again three times at most, and then the person decides. `line_broke` in the core holds the rule.

The system does not say whether it ended a task or the person did on the Lock Screen. Going on alone could spend credit on something that was stopped on purpose, so the app then says that it stopped, and offers “Resume”.

## D195: What the assistant is doing is one state, shown in the conversation, in the list of projects, in the bar and on the Lock Screen

The conversation held only what had been said, so while a request was under way it looked as if nothing happened. Now its last line says what is being done and for how long, as the live line of Tau's chat does. `AgentSession.activity` is the one source: a place that shows it reads that and adds no words of its own, so two places cannot disagree.

The list shows it under the project's name, and so does the page of projects. Every project that is at work has its own (D210).

The bar says it as long as the conversation's line is not in sight. While that line can be read, the bar keeps only what there is to press.

It is not kept with the project. After the work there is an answer or a problem in the conversation, which says more than the last step did.

## D210: Leaving a project does not stop its work. Several projects go on at once

The owner asked for it. The assistant used to work in the open project only, so a look at the page of projects ended a request, and the person came back to “The assistant was still at work here when you left.” Now each project at work has an `AgentSession` of its own, with its model, its conversation, its agents and what waits to be sent. `AppModel.agent` is the one on the screen, and `AppModel.behind` holds the others. An assistant reads and changes only the project of its own session. It cannot move the screen while the person is elsewhere, and is told so.

Every open project holds an engine and a model, so there are at most four behind the one on the screen, and none is added with less than 512 MiB left. Beyond that, leaving stops the work as before, and the app says so at once. Off the screen a project keeps no older geometry. A second after its work ends it is saved and its memory comes back. Only its answer, or what is in its way, stays until the person has been there.

There is one copy of a project in memory, because a second would write over what the first one saved. `way_to_leave` and `way_to_open` in the core hold both rules. An assistant is refused a project that another one works in.

The system gives the app one task in the background for all requests together. It ends with the last of them. A spoken conversation still ends when its project is left, because it is about what is on the screen, but what it asked for goes on. A model on this device answers one request at a time, as before.

## D220: A request for something new gets its project as soon as it has a name

The owner asked for it, after the page of projects stood on “Thinking” for a long time with no project in sight. A new project used to wait for the assistant's own call of `create_project`. The assistant thinks before its first call, for minutes with a demanding request, and the app acts on an answer only when all of it is there (D191). If the same answer also held the model's text, the project waited for that too. Until then there was nothing to open, to leave or to find again.

Now a small model of the pack's `quick` routes is asked for a name beside the assistant, with the least thinking it has. When the name comes, the app makes the project, puts the person's words in it, and the assistant goes on there, so the project can be left at once (D210). When the assistant then asks for a new project, it gets this one, under the name the person has already seen. If it opens another project instead, the early one goes, because it holds nothing but the request, which moves along.

The small model also says when nothing new is asked for, such as with a question. It sees the names of the projects for that. When it fails or is not sure, everything goes as before. It gets a request only if the person allowed its company (D173), which need not be the company of the model they chose, and never while a model on this device is chosen. Such a model still makes its project with its first answer. The instructions are `naming` in the content pack.

`placing_step` in the core holds the order: one request never makes two projects at once, a name that comes late makes nothing, and a project with a model in it is never thrown away.

## D241: Thinking that no longer fits its conversation is left out, and does not end the request

Anthropic ties each thinking block to everything sent before it: the instructions, the tools and the messages. Opus 5.6, Sonnet 5.6 and Fable 5.2 refuse a request in which any of that changed. Rev0 changes it on purpose. A request for something new begins without a project, and since D220 it gets one while the assistant is at its first answer. The assistant then goes on there as the lead of the team, with other instructions and other tools, and takes along what it has thought. So the second request of a new project was refused with "The model provider rejected reasoning replayed from earlier in this chat", and "Go on" sent the same again.

Every request to Anthropic now asks for such a block to be left out (`block_binding`, `drop_block`). Anthropic compares the blocks itself, so this also holds for changes that come later, such as an update of the app between a request and "Go on". What is lost is the thinking before the change. What was said and what the tools gave stays.

## D242: A conversation is put right just before it is sent, by proved rules

D241 mended one way to be refused. The owner asked for the rule behind it, and for the related cases. Suppliers refuse a conversation that is not as they left it, and each checks something else. Rev0 changes conversations on purpose, and new reasons to do so will come. So the rule does not ask why something changed. It reads only what is in the conversation.

Each answer is kept with what it was made under: the model, and a digest of the instructions, the tools and all words before it. `SealedRequest` goes through the conversation from the first message to the last, just before it is sent:

- What a model thought goes back only if the model is the same and the digest at that place is still the one it was made under. The open models are the exception. Their thoughts are plain words that are tied to nothing, so they stay for as long as the model does.
- Google wants its mark on the first call of each answer while a turn goes on. Where that was lost it gets the stand-in that Google documents.
- Each call gets exactly one result, right after it. One without gets "It did not run." A second or a stray result is left out.
- Words that are only spaces go. A thought that was cut off goes. Arguments that were cut off become empty ones.
- The person speaks first and last.

Answers of all suppliers are kept in one form, where each used to be kept in its own. A conversation can therefore go on with another supplier's model, and a call that another model made gets a new name.

`Wire` takes only a `SealedRequest`, and `scripts/lint.sh` refuses another way out. The rules are in `replay.rs`. Its proofs hold for conversations of any length and changes in any order. They assume that suppliers check what they document and what we saw them check, and that digests do not collide. That a supplier changes its own rules cannot be proved here. Against that, D241 stays: Anthropic is still asked to leave out a block that does not fit.

A turn that grows past what a model can read, or past the gateway's 512 messages, is still refused.
