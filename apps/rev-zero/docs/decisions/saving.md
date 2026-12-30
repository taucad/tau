# Decisions: saving

## D577: What an agent saves in the project memory is never refused, and nothing makes room for it

An agent of the owner's could not save what it had built: its note had 616 characters, and the app refused more than 600. It had to shorten the note and try again, and the person read "Could not save". The other limits lost something as well. The 33rd entry pushed out the oldest one, 32 pinned entries refused every new one, a title over 80 characters was refused, and a call that arrived without its text took the entry away.

The limits were there because every request carries the memory's titles and a reading carries its text. So the limits are now on what goes into a request, and not on what is saved:

- **Words are always saved** (`remember` in `core/src/protocol/remember.rs`). There is no answer that refuses them. One without a title gets its first words as the title.
- **Every request names 32 entries**, the pinned ones first and then the newest, and says how many older ones there are (`is_told`).
- **A reading gives 24,000 characters** and names the rest. One that is asked for by its title comes in full (`reads_in_full`).
- **Only an empty text takes an entry away.** A text that is missing changes nothing, and the agent is told.
- **The tool is only offered where there is a project** to keep the memory with.
- **An agent that writes over what another one saved is given the old text**, because two can write about one thing without having read each other's.

Proved for every number of entries and every length: words get a place of their own, no other entry goes, a request never names more than 32, and whatever is saved can be read.

What this costs is some kilobytes in the project's file. The tool still asks for short entries.

## D578: What the disk does not take is held and written later, and nothing unreadable is written over

Going through everything the app saves found these faults, all of which lost something without a word or with one line in a log:

| What was saved              | What went wrong                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The agents and their memory | A save that failed was not tried again, and the agents went on as if it had worked                                  |
| The agents and their memory | A file that could not be read counted as none, and the next save wrote over it                                      |
| A project                   | A save that failed waited for the person's next change, and was lost when the project was left before that          |
| Pictures the person sent    | A failure was not noticed                                                                                           |
| Sign-in and signing keys    | The old one was erased before the new one was written, so a failure in between left none. Signing keys are for good |

One rule answers them, `keep_step` in `core/src/protocol/keep.rs`. The store holds the newest of each thing until the disk has it, gives it to whoever reads that thing, and tries again after 1, 2, 4 and up to 60 seconds, and when the app leaves the screen. So it does not matter that the project was closed meanwhile. The person is told once. The sign-in follows the same rule with the Keychain.

- **Agents go on only when what they were told is on the disk** (`agents_go_on`), so none acts on a "Kept" that is not true yet. While the disk takes nothing they wait, and the person can stop them.
- **A file that could not be read is set aside** as `.agents/unread-1.json` before another is written in its place (`may_write_over`). The memory in it is taken over when it can be read by itself.
- **A secret is replaced in one go** and never erased first (`secret_write`).

Proved with Kani by induction, over any number of saves, refusals and tries: the newest that was asked for is on the disk, or it is held, will be tried again and is what a reader gets. The first try that the disk takes leaves nothing owed. The order of the files within one save was proved before (`saving.rs`), and so was the history of the scene (`specs/scene/SceneStart.tla`, with its log in `scene_log.rs`).

What the proofs take for granted:

- **The app still runs.** If it ends while the disk takes nothing, what was not written since then is gone. No program can keep what it has nowhere to write. That is why the message asks to leave the app open.
- **The system tells the truth**: a file that is written in one go is there whole or not at all, and a write that is reported as done is done.
- **The Swift does what the effects say.** The proofs cover the rule and a model of the store round it. `DemoTeam.fill` runs the real store in CI against a folder that refuses to be written, and checks that the entry is held, read and written later.

Left out on purpose, because they can be made or fetched again: finished geometry, pictures of a project, downloaded models, the content pack and counts of speed. A picture that an agent looked at is left out too: it only illustrates a step, and the step then says nothing of it.
