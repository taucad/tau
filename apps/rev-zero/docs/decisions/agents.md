# Decisions: several agents behind one project

The rules themselves are D70 to D86 in [the charter](../charter.md). These are about the app that carries them out.

## D87: `Team` gives every agent what the core says it is owed, in one loop, and saves the tree before it does

`App/Agent/Team.swift` puts every event through `tree_step`, writes `.agents/team.json`, and only then starts a request, a tool, a check or a wait, each with a deadline. The file holds the tree, the topology it runs under and what the app keeps of each agent, so the three never disagree. It is written after every step and leaves the pictures out. A project that is opened with somebody still at work offers to go on.

The assistant alone keeps the loop it had, in `AgentSession`. It is also what a model on the device gets, so nothing of the agents ever asks a model elsewhere for a person who chose to stay on the device.

## D88: Among several agents a change is refused only when something it writes was changed since its agent read it

The assistant alone is refused after any change by the person, because it is cheap to look again. Two builders that change different files would refuse each other all the time that way. So the document keeps a version for each file and each value, and `change_lands` compares only those that are written.

## D89: Earlier turns of a thread are plain words, as they are for the assistant alone

A turn begins with what was said and the model as it is now. What tools gave in earlier turns is gone. A thread that lives for weeks stays cheap, and nothing stale can be edited.

## D197: A thread takes the place of the panel at the right, and is a screen of its own on a phone

The conversation with the assistant and one thread are read side by side, and the core's rule for columns stays as it is. The list of all threads has the same place, one step back. Under the answer to a request a line leads to each thread it started, with moving dots while it works. Workers are not shown: what they do is one line of the thread that started them.

## D198: The choice of a team belongs to the project it is made in, and to the settings where no project is open

The names on screen are Auto, Solo, Workers and Threads. The person's choice of a model holds for every agent; with Auto each role gets the model and effort the content pack names. Solo stays the usual choice until the others were tried with real models, because what they cost is not measured yet.

## D199: What one agent learns, the others can read in shared notes

A project has one list of at most 32 notes of 600 characters, saved with the tree. Every turn names their titles, and an agent reads them when it needs one, so they cost little in requests that do not. A note with the same title is replaced. An inspector neither reads nor writes any, because it goes by what it sees. The person finds the notes under the list of threads and can delete them.

## D200: Everything said in a conversation has a bubble, teal for the person and grey for the assistant

The assistant's words used to lie straight on the veil over the model, where they were hard to tell from the model and from the next message. The person's bubble is a light shade of Tau's teal and stands at the right. The assistant's is grey and stands at the left, as are the task a thread was given and what went wrong. Both are solid, so the words keep a contrast of at least 9 to 1 whatever part lies behind them.
