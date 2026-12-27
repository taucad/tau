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

Until it goes in, the message stands pale at the end of the conversation with a way to take it back. The proofs say that no message is lost or used twice, that none interrupts, and that none waits while nobody works.
