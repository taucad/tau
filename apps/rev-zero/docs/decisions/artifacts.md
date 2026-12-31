# Decisions: reports and showing them to others

A report is what the assistant found out or worked out about a model, written down so that it can be kept, printed and handed to a shop.

## A report is a folder of the project (D460)

`reports/<name>/` has `report.md`, the pictures it shows, files to hand over and `report.pdf`. A report of a study has its record too, `study.json` (D680). So every version of the project has the report as it was then, it reaches the person's other devices, and nothing new has to be stored or backed up. `ProjectStore` leaves reports out of the model's files, and the way back to a GitHub repository takes them along. The folder is made whole elsewhere and moved into the project in one step.

What others may see is an artifact in Tau: a title, the folder's path, one version, and a key while it is shared. It is written in the record of the project's repository in Tau's Git server, beside the branches it speaks of, so it is changed, moved, restored and deleted with them. A table of its own would have to be kept in step.

## A link shows one version of the folder, to anyone who has it (D461)

A report is private at first. Shared, its link shows the report, its pictures and its files without signing in, and nothing else of the project: not its name, its members or another file. The key stands after the `#`, which browsers do not send with the page's address. Search engines are told to stay away.

The link stays the same when a newer version takes the place of the one before, which only happens when the person or the assistant asks for it. Until then the page of the report says that the link shows an earlier version.

## Taken back, a link never works again (D462)

The key is thrown away, and sharing again makes another. Taking back needs neither a plan nor an open project. When a deleted project is restored, its links are not. The rules are in Lean (`libs/git-engine/specs/lean/ArtifactProofs.lean`), and the server is compared with them.

What somebody has already seen or saved cannot be taken back.

The other rules of a report are in `core/src/protocol/report.rs`. Proved: a file that is let in stays in its folder and never takes the place of the words or the PDF, what is kept has every picture that its words show, the name of a folder needs no change in an address, a new report never takes the folder of another, there is a link only for what Tau Cloud has, and names and sentences from a model stand in a report as they were said, whatever signs are in them.

## The app draws the PDF itself, and the core decides where pages end (D463)

A line of words, a row of a table and a picture are blocks that are never cut. `core/src/protocol/pages.rs` places them one after the other, and Kani proves for any blocks: none is cut, none is lost or out of order, a heading stays with its words and a picture with its caption, and a page ends only where the next thing does not fit. The first draft cut a block when the heights came near the largest number there is, which the proof found.

The system's own ways to a PDF print a web page or a view, and both cut lines and rows. The paper is A4, or Letter where that is usual.

## The assistant has two tools (D464)

`write_report` takes the words in Markdown, says which pictures the app should take from the model as it is now, and which files go along. The app checks every picture the words name before anything is written. `share_report` makes a link or takes it back. Only the assistant that the person talks to has it, and only for when they ask. Both go the way that a tap goes.

## One page has the pictures, the PDF, the link and the files (D465)

It opens from the name of the report in an answer, from the project's settings, or when the assistant shows it. The pictures come one at a time, with their captions; a tap shows them as large as the screen. The PDF can be shared as a file, which needs no account and no network. The switch for the link says who can see the report, and what is missing when there can be no link.

## All artifacts stand in one place, each with its project (D466)

"Artifacts" in the list of projects opens a page with the reports of every project, the newest first or by project. Each line says which project it belongs to and, where that is more than the people in the project, who can see it. A tap opens its page, with the link, the PDF and the way to the project. A long hold shares it, turns its link off or deletes it.

The page puts two lists together. The reports come from the projects on this device, so it works without a network and without an account. Who can see them comes from Tau, which also knows artifacts of projects that are only on another device. `core/src/protocol/artifacts.rs` decides what stands in which line, and Kani proves it: every artifact of both lists is there once, and what stands in one line is the same report. A report is said to be private only when that is known. When Tau does not answer, the page says so, and the choice "With a link" keeps what is not known in sight.

A report that was never shared and is only in a project of another device is not on the page before that project is opened here. Tau hears of a report when it is shared, not before.

## One question for all projects, and no second list (D467)

`GET /v1/artifacts` answers with the artifacts of all projects the person may read. Tau's API asks its Git server for each project's own list at that moment. A table of all artifacts would answer sooner, and could say that a link is gone which still works. A project that could not be read is named in the answer, so that nothing is left out quietly.

## Whether a link shows the newest is read from the versions (D468)

The app compares the files of the report in the version that the link shows with those that are there now. The time a file was written says nothing about that, because a project that was just downloaded has new files with old words. When this device does not have the version that the link shows, the app claims nothing. For a report that is the same, turning the link on again needs no new version, so it also works for a project that is not open.
