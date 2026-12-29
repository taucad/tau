# Decisions: Git

The program's own decisions about Git, `GD1` and on, are in its charter in the Brain. These are the ones about the app.

## GitHub is connected through Tau's GitHub App, in the browser sheet that also signs in

Tau keeps the connection, so the app holds no lasting GitHub token, and the person chooses on GitHub which repositories Tau may see. The page comes back to `com.taucad.revzero:/github` with a proof that only this phone gets. Tau completes the connection only with it, so an address that somebody else started and passed on connects nothing of the person's to them.

## Opening is one tap where a repository has one model, and a list where it has more

The app reads the folders of the newest version of the main branch, without files, and finds the models: a folder with `tau.json`, `main.scad` or `main.field` is one project, and elsewhere each file that can only be a model is one. A script counts only where the folder says so, because most repositories have scripts that are no models. Libraries inside a project are not offered. Opening the same model again shows the project that is there already, with what was changed in it.

## Changes go to a branch of the project's own, when the person sends them

The branch is `rev0/` and the project's name. The person can choose the main branch instead. A new version is made in `core/src/repository.rs` from the repository's own folders with only the changed files put in, so what the project does not use stays as it is to the byte, also what Rev0 cannot open. The name, the file it starts in and the values that were set go into Tau's own files, `tau.json` and `.tau/parameters`, where Tau and Rev0 read them on opening. What else those hold is kept. A repository without `tau.json` gets one only when the model starts in another file than the repository says.

A project remembers the last version of each branch that its own work contains, and a branch moves only from exactly there (`send_step`, proved in `core/proofs/src/send.rs`). GitHub checks the same once more. What was being sent is written down first, so that a lost answer is recognised and nothing is sent twice. Bringing in what others changed is not here yet.

Tau gives the phone a token for the one repository and for reading or writing only. It is kept in memory.

## The page is behind the feature flag GitHub until it has been used with a real account

Archived repositories, and those the person may only read, can be opened, and changes to them stay on the device.

## D315: Where something new is likely, a project's newest version comes with the first answer

Getting it took two requests: what the newest version is, and then that version. Tau's server also takes the branch by its name (`want-ref refs/heads/main`) and answers with the version and what this device lacks in one. Rev0 asks so in two cases: when a project of another device is opened for the first time, and after the cloud refused a version, which means that it has a newer one.

Everywhere else it still asks for the newest version first. Most of the time there is nothing new, and `tau-api` answers that question by itself, without waking the Git server.

A server that does not know the request, or any other failure, leads back to the two requests. Nothing is kept of an answer that is not whole, as before.
