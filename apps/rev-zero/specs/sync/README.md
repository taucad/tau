# Syncing between devices

`DeviceSync.tla` specifies how one Rev0 project stays the same on several devices through one Git branch on Tau Cloud. **No app code implements it, and none is planned for now.** When code starts, the rules a device follows go in a file of their own in `core/src/protocol/` and are proved with Kani, as every other rule is. This specification covers what Kani cannot see, which is several devices, a cloud and requests in flight.

## Run it

```sh
scripts/specs.sh         # everything
scripts/specs.sh quick   # the small models and the mistakes
scripts/specs.sh fast    # every model in seconds, with tlx
```

`expected.json` records the verdict of every configuration, and a changed verdict fails the run.

## What holds

| Property                 | In plain words                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `NoEditVanishes`         | A change someone made is on a device or in the cloud, unless a person replaced it, or it was not saved yet when the app was killed |
| `NoCommitVanishes`       | Every recorded version can still be reached, so it can be opened again                                                             |
| `NoSilentUndo`           | Syncing never puts back a value that a person replaced, unless the merged model did not work and the person is asked               |
| `NoSilentLoss`           | When two devices changed the same thing, the one that is not shown is flagged                                                      |
| `NoFalseQuestion`        | A person is asked only when two changes really disagree                                                                            |
| `OneMergeBase`           | Two histories part at one commit. After a backup is restored it can be two (`AtMostTwoMergeBases`)                                 |
| `RemovedOnlyWhenDeleted` | A project leaves a device only when it was deleted there or in the cloud                                                           |
| `CloudOnlyGrows`         | The cloud's history is never rewritten, and a deletion is final                                                                    |
| `Settles`                | When people stop, every device comes to show the same model, or the project is gone from all of them                               |

`Settles` assumes that the network works again at some point and that the app is opened. It does not assume that anyone answers a question.

## Mistakes it catches

Each `mistake-*` configuration turns one rule off and must fail, so the properties are known to be able to fail.

| Configuration                  | The rule that is turned off                       | What goes wrong                                                                                                    |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `mistake-no-landing-note`      | Note the target before writing files              | A crash part-way leaves a mixture that is then taken for the person's own edit, and a lost change is never flagged |
| `mistake-head-before-files`    | Write the files before moving the branch          | After a crash the old files look like an edit that undoes the other device's work                                  |
| `mistake-land-over-unsaved`    | Record this device's work before bringing in more | An edit still on the screen is overwritten                                                                         |
| `mistake-remembered-base`      | Work out the common ancestor from the history     | After a lost answer, the older of a person's own two edits comes back                                              |
| `mistake-quiet-clash`          | Flag what is not shown                            | A change disappears without a word                                                                                 |
| `mistake-forced-push`          | Name the version a push expects                   | One device erases another's work                                                                                   |
| `mistake-resend-without-fetch` | Fetch after a refusal                             | The device sends the same refused push for ever                                                                    |
| `mistake-delete-drops-unsent`  | Keep a project that has unsent work               | Deleting on one device destroys work on another                                                                    |
| `mistake-missing-is-deleted`   | Treat "no such project" as no news                | Signing in to another account empties the device                                                                   |

`limit-two-bases` records that restoring a backup really can give two merge bases, which is why the merge must handle them.

## Actions and the code to come

| Action                                  | What will perform it                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Edit`, `Answer`                        | `ModelDocument.change`                                                                                    |
| `Save`                                  | `ProjectStore.save`                                                                                       |
| `Record`                                | A commit of the saved files, after a few quiet seconds, at the end of an assistant's turn, and on closing |
| `Fetch`                                 | `git-upload-pack`                                                                                         |
| `BringIn`                               | Fast-forward, or a three-way merge that is built before it is used                                        |
| `LandFile`, `LandDone`                  | Writing the files, then moving `refs/heads/main` on the device                                            |
| `Push`, `Decide`                        | One `git-receive-pack` request, and the cloud's compare-and-swap                                          |
| `LoseAnswer`                            | A timeout, or the app being suspended while the system sends the request                                  |
| `Restore`                               | An iPhone set up from an older backup                                                                     |
| `Delete`, `DeleteLands`, `LearnDeleted` | `DELETE /v1/projects/:id`, and the cloud's `410` answer                                                   |

## What it leaves out

- **Bounds.** Two or three devices, two cells, two to four edits, at most one of each misfortune, one merged model that does not work and one answered question. TLC checks every order of events within those bounds and says nothing beyond them.
- **What is inside a cell.** That a text merge gives the right text, and that two changes which merge cleanly also make sense together, is outside the model. The app builds and measures a merged model before using it.
- **The copies of parts from a library.** They are settled by groups and not by cells, which [`specs/warehouse`](../warehouse/README.md) covers. To this model a group that both changed is one more cell with a clash.
- **Time.** How long to wait before recording, sending or trying again.
- **The conversation**, which stays on the device in the first version.
- **The cloud's own races on deletion**, which `apps/api/specs/project-deletion` covers.
- A save and a landing count as one step once no crash is left to happen, because only a crash can see a half-written file.
