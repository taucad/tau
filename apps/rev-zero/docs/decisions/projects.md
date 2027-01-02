# Decisions: projects

## D180: The app opens on a page with every project as a picture, pinned ones first

The list (D65) stays beside or beneath what is open, and "Projects" at its top leads back to the page. A new project is a page of its own, which "New project" opens. Before the first project there is nothing to show, so the app opens there.

The pictures on the page stand still. For a day they turned as those in the list do (D66), each from 96 pictures of 512 pixels. The owner's phone then stuttered: every tile in sight unpacked two JPEGs twelve times a second and put them together on the processor, and drawing the sets for older projects kept the graphics and the engine busy meanwhile. A page at rest now costs nothing, which CI measures.

They also came one after another, because each tile read its own. `Stills` reads those that come into sight together side by side and shows them in one go, has the first of them before the page is shown at the start of the app, and reads the rest of the page ahead of a scroll. How many it keeps follows `memory_plan`.

One model turns: the one that was touched last, until another is touched or the page is left, which the owner asked for. First it stopped with the touch, and a finger that is on a tile covers it. A pointer turns the tile it is on and gives the surface back when it leaves. It is drawn live on one surface that all tiles share (`Spinner`), at the pace of the screen. Its geometry is on the disk already, so nothing is drawn or stored ahead: the examples took 4 to 150 ms to open again in the simulator. The other ways were weighed: sets of pictures jump from side to side, take megabytes for each model and have to be drawn before anyone asks, a video has the same faults and is slow to start, and a surface for each tile costs memory for tiles that nobody touches.

The surface begins with the drawing that made the still picture, from the same side and at the same size, takes its place only once it is drawn, and picks up speed from rest. When another one's turn comes, it goes back the shorter way along the curve of a glide, whose proofs say that it starts at the speed it had and ends exactly at rest. Which tile has the surface is a proved rule too (`core/src/protocol/spin.rs`): only a touch or a pointer starts a turn, a touch lasts, a turning picture is never cut off by the next, and once all are let go nothing is drawn. A project with several things turns as its whole scene, read from a copy of it (`SceneKeeper.model`), because only an open project's document may write to the scene itself. While one of its things has no shape it stands still. A touch that begins a scroll counts too. Its model is read meanwhile, but comes on the surface only once the page stands still, so that it cannot hold the scroll up.

## D181: A long hold on a project shows it in a bubble, the same in the list and on the page

It was the system's context menu until D186. `picksUp` is the one place it is made.

## D182: Our own rows of buttons take the measures of the system's navigation bar, from `topRow` and `bottomRow`

The system places the buttons of its bar, and an app cannot move them. The list's own header stood 8 points lower and its "New project" was 8 points higher than the buttons beside it, so everything jumped when the screen moved aside.

## D183: The name is written with the wordmark wherever there is room for it: the list, the page of projects, the first screen and About

It is one drawing for all sizes, made from the pixels of the R0 mark. Its e and v are as tall as the R and the zero, which the owner chose among five styles. The mark itself stays on the icon, where the place is square.

## D184: The photos stay in Apple's own picker, with nothing of ours over them

The first time, the system lays a card over the photos that says the app sees only what is chosen. It is drawn outside the app, and no documented setting leaves it out. The other way is to ask for the whole photo library and draw the photos ourselves, which would trade a card seen once for a permission nobody needs to give. The way to close the photos and the handle stand above them, so that they cover neither the card nor a photo. The system writes white on the app's accent there and takes neither a tint of SwiftUI nor one of the view around it. So the accent named in `project.yml` is `SystemAccent`, which is grey in dark, and the app's own white one is `Theme.accent`.

## D185: Over a model there is one row at the top and one at the bottom, and what they hold follows what is going on

The size, its lock, "Place again" and the hints made a second and a third row in the room, the viewer settings a second one outside it, and replies and problems a card of up to six lines above the bar. On a phone that left the model little more than half the height. Now the title says the size in the room and holds the lock, undo, redo and the viewer settings, and a reply takes the place of the composer until it is dismissed. The price is one more tap for each of those. The hints in the room are gone, because the model hangs before the camera and a tap sets it down.

Work takes the place of the other buttons too, but not of the one for the conversation. The conversation covers the model and has no other way out, so without its button nobody could see the model until the work was done.

The title is a menu of our own. The system's cannot show the size, and with a long name the system put undo, redo and the way out of the room behind a button with dots.

## D186: What a long hold picks up is one picture, from the row to the card to the viewer

The owner asked for the card to open the project, with the same picture all the way. The system's context menu cannot do that: it draws the preview in a window of its own and takes it away again before the project opens. So the hold is the system's recognizer, and the card, its three actions and the way there are ours (`ProjectFlight`).

The picture of a project and the viewer look at a model from the same side and frame it by the same rule, so the square that lies exactly over the model can be worked out (`ModelView.square`). The picture is taken from nearer by than a tall window looks from, so the viewer begins as deep as the picture (`isPictured`) and takes its own depth once the picture is gone. The picture waits there until the viewer has drawn the model. A picture in the list turns, so on its way to the card it goes the shorter way round to the side that the viewer begins with. With Reduce Motion the card fades in and out and nothing travels.

## D187: A tap on the page of projects takes the picture to the viewer too

The owner asked for the way from the page to a project to be as seamless as the one from the card. It is the same flight without the stop at the card, so there is one component for both. A tile that is half under a bar comes out from under it rather than jumping in front. The project opens when the picture has arrived, about half a second after the tap, because opening keeps the main thread busy and would hold the picture up. Without a picture, and with Reduce Motion, the project opens as it did before.

## D196: The examples are a page like that of the projects, made of the same parts

The owner asked for it. They were a list of names in a sheet, so what a model looked like was seen only after opening it. Now `PiecePage`, `PieceTile` and `PieceCaption` in `App/DesignSystem/Pieces.swift` draw both pages, and `ProjectFlight` takes a picture from either to the viewer, so a change to one is a change to both. A `Piece` is a project or an example. What differs is only what is true of one of them: an example has headings around it and says what it shows, and its card offers a copy where a project's offers to pin, set up and delete.

Being a page, it takes the place of the open project, as the page of projects does. Leaving a project keeps everything.

The pictures come with the app, about as large as those that it keeps of projects, because building all of the examples on a phone takes minutes. The app draws them itself, so each lies exactly over the model in the viewer. They are `thumbnail.png` in the example's folder, which is also the name of a project's picture, so a copy has its picture from the start.

## D208: The page of projects has Claude's search and filter, with the rows that mean something here

The owner asked for both, and for the same symbol on the button that shows the list. That symbol is two lines of our own drawing (`ListLines`), because SF Symbols has none like it. A wide screen keeps the system's symbol for a column at the side.

Of the rows in Claude's menu, Pinned and Select projects came across. Yours, Team and Shared did not, because every project is the person's own and on this device, and Archived did not, because there is no archive. In their place are what the list could already sort and filter by: single models, assemblies and the order. The page and the list sort alike. What the page leaves out is forgotten when the app starts again, because the app opens there and projects would seem to be lost.

Buttons that belong together stand in one capsule everywhere: `ButtonGroup` in our own rows and the system's own group in a navigation bar. The three over a model were the first to move. The capsule is 16 points narrower than three round buttons with space between them, which the bar to ask in gets.

## D238: A tap in the list opens the project at once, with its model

The owner asked for it, so that changing project does not load the scene again. The screen came back from the side with the old model on it, stood empty for a moment and then showed the new one. Now it comes back with the new model on it.

At first the picture in the row flew to the viewer and turned into the model, as it does from the page (D187). The owner had that taken out on the same day: a picture as small as a row's is grainy when it grows to the width of the screen, and on a phone the way there stuttered. A picture on the page is larger, and still flies.

- **The new project is on the screen before the screen moves.** The row is marked at the tap. The project is opened behind the list, and the screen comes back once the viewer has drawn the model, so nothing is made ready while it slides. After 0.3 seconds it comes back anyway, without the old model.
- **The engine starts away from the main thread**, and the old project is saved behind the scenes. Until then it counts as closing, so nobody reads it half written. Where less than 512 MB is left, one goes before the other comes, as before (`opens_beside`).
- **The models of the projects left last stay on the GPU** (`ReadyScenes`), up to twelve and at most a sixteenth of the memory that is left, never more than 192 MB. They go on a memory warning. This is an exception to the rule that closing frees everything. Such a model is only shown first: the project is built as well, so an old one can never stay. The engine is told which meshes are there already and brings no other.
- **The last tap wins** (`visit`, proved). While a project is being opened a tap on another waits for that, because opening cannot be stopped halfway, and the list stays until the last one is there.

## D245: A project that is left is off the screen first, and saved after that

The owner found that the page of projects came late from an open project. The page waited until the project was put away: its picture was drawn and packed on the main thread, its files, its version and its geometry were written, and every project was read again. Now the page is there at once, and all of that happens behind it.

- **It counts as closing until it is saved** (`farewells`), as it does when another project takes its place (D238). Whoever opens, renames, pins or deletes it waits for that. Where there is no room for two engines, the next project waits too.
- **The page has it right before the disk does.** Its name, place and date come from memory (`relist`). Its picture is drawn when the model has been left alone for a moment, so on leaving there is nothing to draw unless it was changed just before.
- **An open list slides away once the page is behind it**, for the reason in D238: what is laid out while something slides holds it up.
- **No picture is drawn while the main thread waits for it.** The graphics processor says when it is done, and the packing has a thread of its own.
- **A view reads `ModelDocument.about`, not `project`, for everything but the values.** A slider changes `project` with every step, and each view that had read as much as its name from it was laid out again: the whole screen, some sixty times a second.
- **The viewer gives the graphics processor a second picture while it draws the first.** One at a time halved the pace as soon as a picture took longer than a refresh: 53 a second on an iPhone 14 Pro, with a model whose picture takes about 10 ms in the room.
- **CI checks the app's own part**, the time until the project lets go of the screen. The rest is the system's drawing, which on a busy Mac takes 150 to 380 ms and says little about a phone.

## D268: A reading of the disk never puts an older project on the page

The page of projects is read from the disk after most changes, and a reading takes a moment. A project that was left, downloaded, or renamed while it was closed in that moment was on the page as it is now, and then the reading put its older copy back until the next one came. A deleted one came back in the same way. With several projects ending their work together this showed values from before.

So the app counts what happens to the list: each change it makes to a project that is not open, the end of the save that follows, and the beginning of each reading. A reading counts for a project only if it began after the project's last change was on the disk (`reading_is_newest` in `listing.rs`). Otherwise the list keeps what it has. A reading that ends after one that began later is dropped as a whole. The proof `listing_never_goes_back` says that in any order of changes, saves and readings the list never shows an older project, and `listing_believes_the_disk_again` that the next reading after a save always counts. An open project is not counted, because the app asks its document how it is; it counts from when it is left.

## D491: A project of another device has its picture before it is downloaded

The owner found a list full of empty boxes on a new Mac. A project was listed as soon as Tau Cloud knew it, and had a picture only once it had been downloaded, opened and drawn. Tau already keeps one picture for each project, for the cards of its own library (`v1/projects/<id>/preview`), and Rev0 neither sent nor read it. Now it does both, for the list, the page and the long hold.

- **Whoever draws a picture sends it.** It goes to the cloud when it is drawn, at the next look if there is no connection. A picture that a device drew takes the place of the one there. One from before Rev0 counted this may be older than another device's, so it is sent only where there is none (`preview_sending` in `previews.rs`). So the projects that people have already get theirs as soon as a device that has the picture is opened with this version.
- **The list does not say that a picture is new**, only when the project was changed, and the picture follows some time later. So one that is here is asked for again after as long as the change was old, five minutes at least, and one that is missing every five minutes. Proved: a picture that comes late is always found, and a list that nobody changes is asked about less and less.
- **It is not in the project's folder.** That is made when the project comes, and what is in it says whether the project is here. The picture moves there with the download, so nothing goes blank in between, and the first drawing replaces it.
- **Pictures go when the account does.** Signing out and another account remove those of projects that are not here.
- **Tau keeps WebP**, which Apple's systems read and do not write. The core writes it, with the crates `png`, which OpenRSCAD brings anyway, and `image-webp`. Nothing is lost in it, and a picture takes about 100 to 200 KB.

## D269: A new project begins with what to say and what Rev0 can do, and no examples to tap

There were four things to ask for, such as “A phone stand”. The owner found them noisy: they made what somebody else wanted, and said nothing about how to ask for one's own. In their place the page now says what a good request has in it, shows one that has all of it, and lists what can be asked for.

- **It is only read.** Nothing on it is a button, so the bar to ask in is the one thing to do.
- **It takes no side for one way of making.** The owner asked for “build” in place of “print”, so the words hold for a workshop as much as for a printer.
- **It promises only what a person has without turning anything on.** What is behind a switch in Feature flags is not listed, and the view through the camera is left out on a Mac. Circuits are left out until they were tried on a real board.
- **The words are in the app and not in the content pack**, because they say what this version can do. `starters` stays in the pack as an empty list: an app from before reads no pack without it, and so loses its examples too.

## D1470: Syncing is always on. Whoever is signed in has their projects on all their devices

It was a switch in Feature flags, off at first, until the owner had tried it between two devices. It worked, and the owner asked for it to be on for good, so the switch is gone.

- **Signing in is the only condition.** Signed out, a project is on this device alone, and everything works as before. A project of another account is never sent (`goes_to_cloud`).
- **A project goes there when it is open.** One that was made before, and not opened since, is only on this device until then. A report of it says so where its link would be (`ReportLink::NotYet`).
- **Nothing interrupts the person** when the plan has no room or there is no connection. The project's settings say why it stays here.
- **Privacy and Account in the settings say it**, because the words of the switch were the only ones that did. Conversations stay on the device.
