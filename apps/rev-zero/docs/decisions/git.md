# Decisions: Git

The program's own decisions about Git, `GD1` and on, are in its charter in the Brain. These are the ones about the app.

## GitHub is connected through Tau's GitHub App, in the browser sheet that also signs in

Tau keeps the connection, so the app holds no lasting GitHub token, and the person chooses on GitHub which repositories Tau may see. The page comes back to `com.taucad.revzero:/github` with a proof that only this phone gets. Tau completes the connection only with it, so an address that somebody else started and passed on connects nothing of the person's to them.

## Opening is one tap where a repository has one model, and a list where it has more

The app reads the folders of the newest version of the main branch, without files, and finds the models: a folder with `tau.json`, `main.scad` or `main.field` is one project, and elsewhere each file that can only be a model is one. A script counts only where the folder says so, because most repositories have scripts that are no models. Libraries inside a project are not offered. Opening the same model again shows the project that is there already, with what was changed in it.

## Changes go to a branch of the project's own, when the person sends them

The branch is `rev0/` and the project's name. The person can choose the main branch instead. A new version is made in `core/src/repository.rs` from the repository's own folders with only the changed files put in, so what the project does not use stays as it is to the byte, also what Rev0 cannot open. The name, the file it starts in and the values that were set go into Tau's own files, `tau.json` and `.tau/parameters`, where Tau and Rev0 read them on opening. What else those hold is kept. A repository without `tau.json` gets one only when the model starts in another file than the repository says.

A project remembers the last version of each branch that its own work contains, and a branch moves only from exactly there (`send_step`, proved in `core/proofs/src/send.rs`). GitHub checks the same once more. What was being sent is written down first, so that a lost answer is recognised and nothing is sent twice.

Tau gives the phone a token for the one repository and for reading or writing only. It is kept in memory.

## The page is behind the feature flag GitHub until it has been used with a real account

Archived repositories, and those the person may only read, can be opened, and changes to them stay on the device.

## D295: Where others changed the branch, Send brings that into the project first

Before, nothing was sent then. Now the app reads three things from GitHub: the branch as it is, as it was when the project last contained it, and what the project sent to its other branch since. `Versions.meet_elsewhere` merges them with W5's rules, value by value, line by line and otherwise by file, and the result lands in the project like a version of another device. Only then does the app write down that the project contains the branch, so whatever stops in between is done again. Then the changes go.

It happens only on Send and only for the branch the changes go to. Nothing on GitHub is watched, so nothing in the project moves by itself.

## D296: What GitHub had and has goes into the project's own history

The two histories have nothing in common, because the project's versions hold its folder alone. Three small versions join them: what the repository had, what it has now, and one that says the project began from the first. Every rule for versions then holds as it is: a question names its two sides, other devices see the same one, and undo and signatures work. Without the first two, a question could not be asked again after a restart.

## D297: Where both changed the same, theirs is shown, the person is asked, and nothing is sent yet

This is what happens between two devices (`settle`). Sending at once would leave out what the person had just asked to send. The next Send sends what the project shows then, whether they have answered or not. If what both made together does not build, theirs is taken whole and the person is asked about everything of their own that differs.

## D298: The next change names both branches where the project's work is in two

A project can have sent to its own branch and then bring in the main one. The next change goes on from the main one and names the other as a second parent (`after_bringing`), so each branch only goes forward. Kani proves that for any order of opening, bringing in and sending. What was sent and then taken in on GitHub, merged or squashed, is not news and is not asked about (`common`).

`core/examples/bring.rs` plays it against stock Git that lets no branch go back: people who change both branches, merge and squash, lost answers, and stops in between.

## D299: A repository without `tau.json` counts as one that says what the project says

Rev0 describes every project in that file, and many repositories have none. The app fills in the project's own name and the file that version starts in, so that a missing file is no change. If somebody adds one later, its name is taken.

## D315: Where something new is likely, a project's newest version comes with the first answer

Getting it took two requests: what the newest version is, and then that version. Tau's server also takes the branch by its name (`want-ref refs/heads/main`) and answers with the version and what this device lacks in one. Rev0 asks so in two cases: when a project of another device is opened for the first time, and after the cloud refused a version, which means that it has a newer one.

Everywhere else it still asks for the newest version first. Most of the time there is nothing new, and `tau-api` answers that question by itself, without waking the Git server.

A server that does not know the request, or any other failure, leads back to the two requests. Nothing is kept of an answer that is not whole, as before.

## D490: A project of another device is here only once its files are, and the core says so

Opening a project for the first time on a device always failed with "of a kind that Rev0 cannot open". A new repository had no newest version yet, "is the cloud ahead" answered no when there was nothing to compare with, and so no file was written. The app then looked for `tau.json`, found none, and took that for a foreign kind of project. The second try worked, because the first had left a start behind. `core/examples/devices.rs` did not see it: it records before it fetches, which makes the start.

Three things make that state impossible to express:

- **A repository always has a newest version.** Opening one makes the empty start, and `head` returns a version instead of perhaps one.
- **`Versions.arrive` is the only way in.** It notes, writes and only then describes, and what describes takes a value that only a finished arrival makes. The app no longer puts the steps together.
- **A refusal names a file and what is wrong with it.** There is no answer for "some other kind".

What a model can start in is one rule now (`start_kind`), for links, GitHub and other devices. The app had a list of its own without lattices and circuit boards, so those never opened on a second device.

Kani proves on `protocol/arrive.rs`, by induction over a stop at any point and a newer version in between, that a project is described only when its files are the cloud's newest version, that every arrival ends, and that a project can start in whatever file the assistant may write a model in. `core/examples/arrive.rs` ties it to the disk and to stock Git.
