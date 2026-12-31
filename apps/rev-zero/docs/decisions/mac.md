# Decisions: the Mac app, and choices at the button

See [the charter](../charter.md) for what these belong to.

## D422: The Mac app is a target of its own, over the same screens

`RevZeroMac` in `project.yml` builds the files of `App/` that hold for both, and `Mac/` for what a Mac does differently: its window with a sidebar, toolbar and inspector, its settings window and its slideshow. `App/DesignSystem/Host.swift` answers what the system does under another name. No screen asks which platform it is on where the core can say it.

Considered: the iPad app as it is, whose choices opened as sheets in the middle and which has no windows of its own; and Mac Catalyst, which keeps UIKit's manners. Neither is how a Mac works.

## D423: A thing opens at the button that has it

`opens_as` says how, from what is opened and the room there is. Things to do are the system's menu at the button on every screen, so an iPad no longer has a sheet for them. The models are a card at the button from the width of a window with a panel beside the model on, and a sheet below that. Proved in `opens.rs`: no choice opens in the middle of a window with room for it, and a card always fits its window. On a Mac a card may reach out of the window, so there it always opens at the button.

## D424: What the pointer does is proved

`pointer.rs` says what a drag, a scroll and a pinch do to the view: the main button turns it, with ⇧ or another button it moves, with ⌘ it zooms, and after a moment on a joint it moves the part. A tap and a click are one rule (`tap.rs`).

## D425: The menu bar is the core's list of actions

`AppMenus` shows `acts()` in the menus that `act_menu` names, on a Mac and on an iPad, where holding ⌘ lists them. Each is off with a reason from `act_stands`. While words are being written, undo is about the words.

## D426: CI photographs the Mac app

`scripts/photograph-mac.sh` opens the app, which goes through its screens (`Mac/Tour.swift`), in light and dark. macOS ends an app at once that asks for the associated domains without a profile from Apple, so the script signs its copy without them.

## D427: The bar of a window is the page itself

The system draws a bar in a colour of its own over a view that does not scroll, so the model had a white strip above it in light, a grey one in dark, and a line under both. Now the paper goes from the top edge to the bottom in every column and in the settings, and the panel beside the model and the sheets have the same paper. What scrolls beneath the bar fades into the paper before it reaches the title (`Mac/Seamless.swift`), and before the bar at the foot (`overPaper`).

A sheet had the same two strips, one for its title and one for its button, and no word of SwiftUI changes their colour. So on a Mac the app draws both itself, on the page's paper (`Closing.swift`).

## D440: A picture on the clipboard goes with the request

Command-V with a picture puts it beside the words, and so do copied files of pictures. A field for words turns a picture away before any other part of the app is asked, so `Mac/Pasting.swift` hears the keys of its window first. What a paste brings is in `protocol/pasting.rs`. Proved: a paste into another field is left to it, and words are never lost to a picture of them. A copied file is meant itself and not its name.

A report and the files with it can be pulled into the Finder or another app. The model itself is saved from the menu, because its file is only made when somebody asks for it.

Not done: the "Paste" of the Edit menu stays grey over a picture, and an iPad with a keyboard does not take one.
